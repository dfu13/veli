import { extractAppId } from './config';
import {
  computeAllStats,
  computeStateFingerprint,
  createEmptyState,
  DIM_ORDER,
  emptyRankings,
  TIER_ORDER,
  TIERS,
} from './ranking';
import type {
  ConnectedSheet,
  DimensionKey,
  HistoryEntry,
  Player,
  StoredAuthSession,
  TierKey,
  VeliState,
} from './types';

const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const REQUIRED_TABS = ['Players', 'Rankings', 'History'] as const;

export class GoogleApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'GoogleApiError';
    this.status = status;
  }
}

export class SheetConflictError extends Error {
  remoteState: VeliState;
  remoteFingerprint: string;
  constructor(remoteState: VeliState, remoteFingerprint: string) {
    super('This Google Sheet was updated in another window or by another user.');
    this.name = 'SheetConflictError';
    this.remoteState = remoteState;
    this.remoteFingerprint = remoteFingerprint;
  }
}

/* Global declarations for Google Identity Services & Picker scripts */
declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            callback: (resp: { access_token?: string; expires_in?: number; error?: string; error_description?: string }) => void;
            error_callback?: (err: { type?: string; message?: string }) => void;
          }) => {
            requestAccessToken: (override?: { prompt?: string }) => void;
          };
          revoke: (token: string, done?: () => void) => void;
        };
      };
      picker?: {
        PickerBuilder: new () => GooglePickerBuilder;
        DocsView: new (viewId?: unknown) => GoogleDocsView;
        ViewId: { SPREADSHEETS: unknown };
        DocsViewMode: { LIST: unknown };
        Action: { PICKED: string; CANCEL: string };
        Feature: { NAV_HIDDEN: unknown };
      };
    };
    gapi?: {
      load: (api: string, callback: () => void) => void;
    };
  }
}

interface GoogleDocsView {
  setIncludeFolders: (v: boolean) => GoogleDocsView;
  setOwnedByMe: (v: boolean) => GoogleDocsView;
  setMimeTypes: (m: string) => GoogleDocsView;
  setLabel: (label: string) => GoogleDocsView;
  setMode: (mode: unknown) => GoogleDocsView;
}

interface GooglePickerBuilder {
  setTitle: (title: string) => GooglePickerBuilder;
  addView: (view: unknown) => GooglePickerBuilder;
  setOAuthToken: (token: string) => GooglePickerBuilder;
  setDeveloperKey: (key: string) => GooglePickerBuilder;
  setAppId: (appId: string) => GooglePickerBuilder;
  setCallback: (cb: (data: { action: string; docs?: Array<{ id: string; name: string }> }) => void) => GooglePickerBuilder;
  build: () => { setVisible: (visible: boolean) => void };
}

function waitFor(check: () => boolean, timeoutMs = 8000): Promise<void> {
  if (check()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = window.setInterval(() => {
      if (check()) {
        window.clearInterval(timer);
        resolve();
      } else if (Date.now() - start > timeoutMs) {
        window.clearInterval(timer);
        reject(new Error('Google scripts failed to load. Check your internet connection or ad blocker.'));
      }
    }, 80);
  });
}

let pickerLoaded = false;

async function ensurePickerLoaded(): Promise<void> {
  await waitFor(() => Boolean(window.gapi));
  if (pickerLoaded && window.google?.picker) return;
  await new Promise<void>((resolve) => {
    window.gapi!.load('picker', () => {
      pickerLoaded = true;
      resolve();
    });
  });
}

export async function signInWithGoogle(
  clientId: string,
  prompt: '' | 'consent' | 'select_account' = '',
): Promise<{ accessToken: string; expiresAt: number }> {
  if (!clientId) {
    throw new Error('Google Client ID is not configured yet.');
  }
  await waitFor(() => Boolean(window.google?.accounts?.oauth2));

  return new Promise((resolve, reject) => {
    const tokenClient = window.google!.accounts!.oauth2!.initTokenClient({
      client_id: clientId,
      scope: DRIVE_FILE_SCOPE,
      callback: (resp) => {
        if (resp.error || !resp.access_token) {
          reject(new Error(resp.error_description || resp.error || 'Google sign-in failed'));
          return;
        }
        const ttlSec = typeof resp.expires_in === 'number' ? resp.expires_in : 3600;
        resolve({
          accessToken: resp.access_token,
          expiresAt: Date.now() + Math.max(60, ttlSec - 120) * 1000,
        });
      },
      error_callback: (err) => {
        reject(new Error(err.message || err.type || 'Google sign-in popup was closed'));
      },
    });

    tokenClient.requestAccessToken({ prompt });
  });
}

export function signOutGoogle(accessToken: string | null): void {
  if (accessToken && window.google?.accounts?.oauth2) {
    try {
      window.google.accounts.oauth2.revoke(accessToken);
    } catch {
      // ignore
    }
  }
}

export function startWorkerSignIn(workerUrl: string): void {
  const loginUrl = new URL(`${workerUrl.replace(/\/+$/, '')}/auth/login`);
  loginUrl.searchParams.set('origin', window.location.origin);
  loginUrl.searchParams.set('returnPath', `${window.location.pathname}${window.location.search}`);
  window.location.assign(loginUrl.toString());
}

export function consumeWorkerAuthHash(): { auth?: StoredAuthSession; error?: string } | null {
  const rawHash = window.location.hash || '';
  if (!rawHash.startsWith('#veli_auth=') && !rawHash.startsWith('#veli_auth_error=')) {
    return null;
  }

  // Strip sensitive token fragment from address bar immediately
  try {
    const cleanUrl = `${window.location.pathname}${window.location.search}`;
    window.history.replaceState({}, '', cleanUrl);
  } catch {
    // ignore
  }

  if (rawHash.startsWith('#veli_auth_error=')) {
    return { error: decodeURIComponent(rawHash.slice('#veli_auth_error='.length)) };
  }

  try {
    const b64url = rawHash.slice('#veli_auth='.length);
    const padded = b64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64url.length % 4)) % 4);
    const jsonStr = new TextDecoder().decode(Uint8Array.from(atob(padded), (c) => c.charCodeAt(0)));
    const parsed = JSON.parse(jsonStr) as Partial<StoredAuthSession>;
    if (typeof parsed.accessToken === 'string' && typeof parsed.expiresAt === 'number') {
      return {
        auth: {
          accessToken: parsed.accessToken,
          expiresAt: parsed.expiresAt,
          session: typeof parsed.session === 'string' ? parsed.session : '',
        },
      };
    }
  } catch {
    return { error: 'Could not read Google login response' };
  }
  return { error: 'Incomplete Google login response' };
}

export async function refreshViaWorker(
  workerUrl: string,
  session: string,
): Promise<StoredAuthSession> {
  const res = await fetch(`${workerUrl.replace(/\/+$/, '')}/auth/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ session }),
  });

  const data = (await res.json().catch(() => ({}))) as Partial<StoredAuthSession> & {
    error?: string;
    detail?: string;
  };

  if (!res.ok || !data.accessToken || typeof data.expiresAt !== 'number') {
    throw new GoogleApiError(data.detail || data.error || 'Session refresh expired', res.status || 401);
  }

  return {
    accessToken: data.accessToken,
    expiresAt: data.expiresAt,
    session: typeof data.session === 'string' ? data.session : session,
  };
}

export async function logoutViaWorker(workerUrl: string, session: string): Promise<void> {
  if (!workerUrl || !session) return;
  try {
    await fetch(`${workerUrl.replace(/\/+$/, '')}/auth/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session }),
    });
  } catch {
    // best-effort logout
  }
}

export async function openSheetPicker(
  accessToken: string,
  apiKey: string,
  clientId: string,
): Promise<{ id: string; name: string } | null> {
  if (!apiKey) {
    throw new Error('Google API Key is required to open the Drive File Picker.');
  }
  await ensurePickerLoaded();

  const pickerNs = window.google!.picker!;
  const appId = extractAppId(clientId);

  const myDriveView = new pickerNs.DocsView(pickerNs.ViewId.SPREADSHEETS)
    .setOwnedByMe(true)
    .setIncludeFolders(true)
    .setMimeTypes('application/vnd.google-apps.spreadsheet')
    .setMode(pickerNs.DocsViewMode.LIST)
    .setLabel('My Drive');

  const sharedView = new pickerNs.DocsView(pickerNs.ViewId.SPREADSHEETS)
    .setOwnedByMe(false)
    .setIncludeFolders(false)
    .setMimeTypes('application/vnd.google-apps.spreadsheet')
    .setMode(pickerNs.DocsViewMode.LIST)
    .setLabel('Shared with me');

  return new Promise((resolve) => {
    const builder = new pickerNs.PickerBuilder()
      .setTitle('Select a Google Sheet for Veli')
      .addView(myDriveView)
      .addView(sharedView)
      .setOAuthToken(accessToken)
      .setDeveloperKey(apiKey)
      .setCallback((data) => {
        if (data.action === pickerNs.Action.PICKED && data.docs?.[0]) {
          resolve({ id: data.docs[0].id, name: data.docs[0].name });
        } else if (data.action === pickerNs.Action.CANCEL) {
          resolve(null);
        }
      });

    if (appId) builder.setAppId(appId);
    builder.build().setVisible(true);
  });
}

async function googleFetch<T>(url: string, accessToken: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, { ...init, headers });
  if (!res.ok) {
    let msg = `Google API error (${res.status})`;
    try {
      const errJson = (await res.json()) as { error?: { message?: string } };
      if (errJson.error?.message) msg = errJson.error.message;
    } catch {
      // ignore body parse failure
    }
    throw new GoogleApiError(msg, res.status);
  }
  return (await res.json()) as T;
}

export async function getSheetMetadata(
  accessToken: string,
  sheetId: string,
): Promise<ConnectedSheet> {
  const fileMeta = await googleFetch<{
    id: string;
    name: string;
    version?: string | number;
    modifiedTime?: string;
    capabilities?: { canEdit?: boolean };
  }>(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(sheetId)}?fields=id,name,version,modifiedTime,capabilities(canEdit)`,
    accessToken,
  );

  return {
    id: fileMeta.id,
    name: fileMeta.name || 'Veli Rankings',
    canEdit: Boolean(fileMeta.capabilities?.canEdit),
    revision: String(fileMeta.version ?? fileMeta.modifiedTime ?? ''),
  };
}

export async function createVeliSheet(
  accessToken: string,
  title: string,
  initialState?: VeliState,
): Promise<{ sheet: ConnectedSheet; fingerprint: string }> {
  const created = await googleFetch<{ spreadsheetId: string; properties?: { title?: string } }>(
    'https://sheets.googleapis.com/v4/spreadsheets',
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        properties: { title: title.trim() || 'Veli Volleyball Rankings' },
        sheets: REQUIRED_TABS.map((tabTitle) => ({
          properties: { title: tabTitle },
        })),
      }),
    },
  );

  const seed = initialState || createEmptyState();
  const saved = await saveToSheet(accessToken, created.spreadsheetId, seed, { force: true });

  const sheet: ConnectedSheet = {
    id: created.spreadsheetId,
    name: created.properties?.title || title || 'Veli Volleyball Rankings',
    canEdit: true,
    revision: saved.revision,
  };

  return { sheet, fingerprint: saved.fingerprint };
}

function tierLabelToKey(raw: string): TierKey | null {
  const lower = raw.trim().toLowerCase();
  if (lower === 'elite' || lower === 'good') return 'elite';
  if (lower === 'solid' || lower === 'okay' || lower === 'ok') return 'solid';
  if (lower === 'developing' || lower === 'bad') return 'developing';
  return null;
}

export function parseSheetValuesToState(
  playerRows: Array<Array<string | number>>,
  rankingRows: Array<Array<string | number>>,
  historyRows: Array<Array<string | number>>,
): VeliState {
  const players: Record<string, Player> = {};
  for (const row of playerRows) {
    const id = String(row[0] ?? '').trim();
    const name = String(row[1] ?? '').trim();
    const rawCreated = Number(row[2]);
    const createdAt = Number.isFinite(rawCreated) ? rawCreated : 0;
    if (id && name) {
      players[id] = { id, name, createdAt };
    }
  }

  const rankings = emptyRankings();
  const staged: Record<DimensionKey, Record<TierKey, Array<{ pos: number; pid: string }>>> = {
    passing: { elite: [], solid: [], developing: [] },
    hitting: { elite: [], solid: [], developing: [] },
    serving: { elite: [], solid: [], developing: [] },
    blocking: { elite: [], solid: [], developing: [] },
    setting: { elite: [], solid: [], developing: [] },
  };

  for (const row of rankingRows) {
    const dim = String(row[0] ?? '').trim().toLowerCase() as DimensionKey;
    const tier = tierLabelToKey(String(row[1] ?? ''));
    const pos = Number(row[2]);
    const pid = String(row[3] ?? '').trim();
    if (DIM_ORDER.includes(dim) && tier && pid && players[pid]) {
      staged[dim][tier].push({ pos: Number.isFinite(pos) ? pos : 9999, pid });
    }
  }

  for (const dim of DIM_ORDER) {
    const seen = new Set<string>();
    for (const tier of TIER_ORDER) {
      staged[dim][tier].sort((a, b) => a.pos - b.pos);
      rankings[dim][tier] = staged[dim][tier]
        .map((x) => x.pid)
        .filter((pid) => {
          if (seen.has(pid)) return false;
          seen.add(pid);
          return true;
        });
    }
  }

  const history: HistoryEntry[] = [];
  for (const row of historyRows) {
    const id = String(row[0] ?? '').trim();
    const rawTs = Number(row[1]);
    const timestamp = Number.isFinite(rawTs) ? rawTs : 0;
    const rawDim = String(row[2] ?? '').trim().toLowerCase();
    const dim = (DIM_ORDER.includes(rawDim as DimensionKey) ? rawDim : 'overall') as DimensionKey | 'overall';
    const playerId = String(row[3] ?? '').trim();
    const text = String(row[4] ?? '').trim();
    if (id && text) {
      history.push({ id, timestamp, dim, playerId, text });
    }
  }

  return { players, rankings, history: history.slice(0, 60) };
}

export function serializeStateToSheetValues(state: VeliState): {
  playerValues: Array<Array<string | number>>;
  rankingValues: Array<Array<string | number>>;
  historyValues: Array<Array<string | number>>;
} {
  const stats = computeAllStats(state);

  const playerValues: Array<Array<string | number>> = [
    ['id', 'name', 'createdAt'],
    ...Object.values(state.players)
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
      .map((p) => [p.id, p.name, p.createdAt]),
  ];

  const rankingValues: Array<Array<string | number>> = [
    ['dimension', 'tier', 'position', 'playerId', 'playerName', 'score'],
  ];
  for (const dim of DIM_ORDER) {
    for (const tier of TIER_ORDER) {
      const list = state.rankings[dim][tier];
      list.forEach((pid, idx) => {
        const p = state.players[pid];
        const st = stats.byDim[dim][pid];
        if (p) {
          rankingValues.push([
            dim,
            TIERS[tier].label,
            idx + 1,
            pid,
            p.name,
            st ? st.score : '',
          ]);
        }
      });
    }
  }

  const historyValues: Array<Array<string | number>> = [
    ['id', 'timestamp', 'dimension', 'playerId', 'text'],
    ...state.history.slice(0, 60).map((h) => [h.id, h.timestamp, h.dim, h.playerId, h.text]),
  ];

  return { playerValues, rankingValues, historyValues };
}

export async function readSheetState(
  accessToken: string,
  sheetId: string,
): Promise<{ state: VeliState; fingerprint: string }> {
  const ranges = ['Players!A2:C', 'Rankings!A2:F', 'History!A2:E']
    .map((r) => `ranges=${encodeURIComponent(r)}`)
    .join('&');

  const data = await googleFetch<{
    valueRanges?: Array<{ values?: string[][] }>;
  }>(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values:batchGet?${ranges}`,
    accessToken,
  );

  const playerRows = data.valueRanges?.[0]?.values || [];
  const rankingRows = data.valueRanges?.[1]?.values || [];
  const historyRows = data.valueRanges?.[2]?.values || [];

  const parsed = parseSheetValuesToState(playerRows, rankingRows, historyRows);
  return { state: parsed, fingerprint: computeStateFingerprint(parsed) };
}

export async function loadFromSheet(
  accessToken: string,
  sheetId: string,
): Promise<{ sheet: ConnectedSheet; state: VeliState; fingerprint: string }> {
  // 1. Check Drive file metadata + canEdit capability + revision (detects Viewer vs Editor on shared sheets)
  const sheet = await getSheetMetadata(accessToken, sheetId);

  // 2. Inspect existing tabs
  const spreadsheetMeta = await googleFetch<{
    sheets?: Array<{ properties?: { title?: string } }>;
  }>(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}?fields=sheets.properties.title`,
    accessToken,
  );

  const existingTabs = new Set(
    (spreadsheetMeta.sheets || [])
      .map((s) => s.properties?.title)
      .filter((t): t is string => Boolean(t)),
  );

  const missingTabs = REQUIRED_TABS.filter((tab) => !existingTabs.has(tab));

  if (missingTabs.length > 0) {
    if (!sheet.canEdit) {
      throw new Error('This shared Google Sheet does not appear to be initialized by Veli yet.');
    }
    await googleFetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}:batchUpdate`,
      accessToken,
      {
        method: 'POST',
        body: JSON.stringify({
          requests: missingTabs.map((tabTitle) => ({
            addSheet: { properties: { title: tabTitle } },
          })),
        }),
      },
    );
    // Write initial headers if completely fresh
    if (missingTabs.length === REQUIRED_TABS.length) {
      const empty = createEmptyState();
      const saved = await saveToSheet(accessToken, sheetId, empty, { force: true });
      sheet.revision = saved.revision || sheet.revision;
      return { sheet, state: empty, fingerprint: saved.fingerprint };
    }
  }

  // 3. Read all 3 tabs in one batchGet
  const { state, fingerprint } = await readSheetState(accessToken, sheetId);
  return { sheet, state, fingerprint };
}

export async function saveToSheet(
  accessToken: string,
  sheetId: string,
  state: VeliState,
  options?: { expectedFingerprint?: string | null; force?: boolean },
): Promise<{ fingerprint: string; revision: string }> {
  // Pre-write conflict check: verify no other window/device/editor modified the Sheet since our last sync
  if (!options?.force && options?.expectedFingerprint) {
    const remote = await readSheetState(accessToken, sheetId);
    if (remote.fingerprint !== options.expectedFingerprint) {
      throw new SheetConflictError(remote.state, remote.fingerprint);
    }
  }

  const { playerValues, rankingValues, historyValues } = serializeStateToSheetValues(state);

  // Clear existing ranges first so removed rows don't linger
  await googleFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values:batchClear`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        ranges: ['Players!A:C', 'Rankings!A:F', 'History!A:E'],
      }),
    },
  );

  // Write fresh normalized snapshot (RAW prevents spreadsheet formula injection)
  await googleFetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values:batchUpdate`,
    accessToken,
    {
      method: 'POST',
      body: JSON.stringify({
        valueInputOption: 'RAW',
        data: [
          { range: 'Players!A1', values: playerValues },
          { range: 'Rankings!A1', values: rankingValues },
          { range: 'History!A1', values: historyValues },
        ],
      }),
    },
  );

  // Best-effort refresh Drive revision metadata so our own write doesn't trigger a focus reload
  let revision = '';
  try {
    const meta = await getSheetMetadata(accessToken, sheetId);
    revision = meta.revision || '';
  } catch {
    // Non-fatal: fingerprint check still protects saves
  }

  return { fingerprint: computeStateFingerprint(state), revision };
}
