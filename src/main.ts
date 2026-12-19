import './styles.css';
import {
  clearGoogleConfigOverride,
  clearSavedAuthSession,
  clearSavedSheetMeta,
  getGoogleConfig,
  getSavedAuthSession,
  getSavedSheetMeta,
  saveAuthSession,
  saveGoogleConfigOverride,
  saveSheetMeta,
} from './config';
import {
  consumeWorkerAuthHash,
  createVeliSheet,
  getSheetMetadata,
  GoogleApiError,
  loadFromSheet,
  logoutViaWorker,
  openSheetPicker,
  readSheetState,
  refreshViaWorker,
  saveToSheet,
  SheetConflictError,
  signInWithGoogle,
  signOutGoogle,
  startWorkerSignIn,
} from './googleSheets';
import {
  computeOptimalLineups,
  type CourtSlot,
  type LineupRecommendation,
  type LineupRole,
} from './lineups';
import {
  addHistory,
  computeAllStats,
  computeDimensionStats,
  computeScoreForIndex,
  computeStateFingerprint,
  createEmptyState,
  createSampleState,
  DIM_META,
  DIM_ORDER,
  loadLocalState,
  normalizeState,
  pickNextDuel,
  removePlayerFromDimension,
  saveLocalState,
  TIER_ORDER,
  TIER_PICKER_ORDER,
  TIERS,
  type DuelPair,
} from './ranking';
import type {
  AllStats,
  ConnectedSheet,
  DimensionKey,
  DimensionStat,
  PlayerOverallItem,
  SyncStatus,
  TierKey,
  VeliState,
} from './types';

/* ============================================================
   APPLICATION STATE
============================================================ */
interface RankSlot {
  status: 'idle' | 'comparing' | 'done';
  existingStat: DimensionStat | null;
  tier: TierKey | null;
  pool: string[];
  lo: number;
  hi: number;
  mid: number;
  insertIndex: number | null;
  undoStack: Array<{ lo: number; hi: number; mid: number; comparisonsMade: number }>;
  comparisonsMade: number;
}

interface RankSession {
  playerId: string | null;
  name: string;
  slots: Record<DimensionKey, RankSlot>;
}

let state: VeliState = loadLocalState();

const ui: {
  view: 'rankings' | 'lineups' | 'duel' | 'activity';
  dimension: 'overall' | DimensionKey;
  search: string;
  tier: 'ALL' | TierKey;
  duelDim: 'mixed' | DimensionKey;
  duelStreak: number;
  currentDuel: DuelPair | null;
  lastDuelKey: string | null;
  lineupSelectedIds: string[];
} = {
  view: 'rankings',
  dimension: 'overall',
  search: '',
  tier: 'ALL',
  duelDim: 'mixed',
  duelStreak: 0,
  currentDuel: null,
  lastDuelKey: null,
  lineupSelectedIds: [],
};

const TAB_SYNC_KEY = 'veli_tab_sync_v1';
const TAB_ID = `tab_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const REMOTE_CHECK_MIN_INTERVAL_MS = 4000;

interface TabSyncMessage {
  tabId: string;
  sheetId: string | null;
  fingerprint: string;
  revision: string;
  syncedToCloud: boolean;
  updatedAt: number;
  state: VeliState;
}

const cloud: {
  accessToken: string | null;
  tokenExpiresAt: number;
  workerSession: string;
  sheet: ConnectedSheet | null;
  status: SyncStatus;
  statusMessage: string;
  pendingUrlSheetId: string | null;
  needsPickerForUrlSheet: boolean;
  saveQueue: Promise<void>;
  lastSyncedFingerprint: string | null;
  conflictPendingState: VeliState | null;
  conflictRemoteState: VeliState | null;
  conflictRemoteFingerprint: string | null;
  lastRemoteCheckAt: number;
  remoteCheckInFlight: boolean;
  deferredRefresh: boolean;
} = {
  accessToken: null,
  tokenExpiresAt: 0,
  workerSession: '',
  sheet: null,
  status: 'local',
  statusMessage: '',
  pendingUrlSheetId: null,
  needsPickerForUrlSheet: false,
  saveQueue: Promise.resolve(),
  lastSyncedFingerprint: null,
  conflictPendingState: null,
  conflictRemoteState: null,
  conflictRemoteFingerprint: null,
  lastRemoteCheckAt: 0,
  remoteCheckInFlight: false,
  deferredRefresh: false,
};

let rankSession: RankSession | null = null;

/* ============================================================
   THEME HANDLING
============================================================ */
const THEME_KEY = 'veli_theme_v1';

function initTheme(): void {
  let theme = 'light';
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    if (saved === 'dark' || saved === 'light') {
      theme = saved;
    } else if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
      theme = 'dark';
    }
  } catch {
    // ignore
  }
  document.documentElement.dataset.theme = theme;
}

function toggleTheme(): void {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try {
    window.localStorage.setItem(THEME_KEY, next);
  } catch {
    // ignore
  }
  renderThemeIcon();
}

function renderThemeIcon(): void {
  const btn = document.getElementById('btn-theme');
  if (!btn) return;
  const isDark = document.documentElement.dataset.theme === 'dark';
  btn.setAttribute('aria-label', isDark ? 'Switch to light mode' : 'Switch to dark mode');
  btn.innerHTML = isDark
    ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line></svg>`
    : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>`;
}

/* ============================================================
   HELPERS
============================================================ */
function esc(str: unknown): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function tierRingClass(tier: TierKey | null | undefined): string {
  return tier && TIERS[tier] ? TIERS[tier].ringClass : 'tier-unranked-ring';
}

function formatScore(val: number | null | undefined): string {
  return val === null || val === undefined ? '—' : Number(val).toFixed(1);
}

function timeAgo(ts: number): string {
  const sec = Math.max(1, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

function isReadOnly(): boolean {
  return Boolean(cloud.sheet && !cloud.sheet.canEdit);
}

function showToast(message: string): void {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = `<span class="toast-dot"></span><span>${esc(message)}</span>`;
  container.appendChild(el);
  window.setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 180ms ease';
    window.setTimeout(() => el.remove(), 200);
  }, 2800);
}

function setUrlSheetParam(sheetId: string | null): void {
  try {
    const url = new URL(window.location.href);
    if (sheetId) url.searchParams.set('sheet', sheetId);
    else url.searchParams.delete('sheet');
    window.history.replaceState({}, '', url.toString());
  } catch {
    // ignore
  }
}

/* ============================================================
   PERSISTENCE (LOCAL + GOOGLE SHEETS AUTO-SYNC)
============================================================ */
function applyAuthSession(auth: { accessToken: string; expiresAt: number; session?: string }): void {
  cloud.accessToken = auth.accessToken;
  cloud.tokenExpiresAt = auth.expiresAt;
  if (typeof auth.session === 'string') {
    cloud.workerSession = auth.session;
  }
  saveAuthSession({
    accessToken: cloud.accessToken,
    expiresAt: cloud.tokenExpiresAt,
    session: cloud.workerSession,
  });
}

async function getValidAccessTokenSilently(): Promise<string | null> {
  if (cloud.accessToken && Date.now() < cloud.tokenExpiresAt) {
    return cloud.accessToken;
  }
  const cfg = getGoogleConfig();
  if (cloud.workerSession && cfg.authWorkerUrl) {
    try {
      const refreshed = await refreshViaWorker(cfg.authWorkerUrl, cloud.workerSession);
      applyAuthSession(refreshed);
      return refreshed.accessToken;
    } catch {
      clearSavedAuthSession();
      cloud.accessToken = null;
      cloud.tokenExpiresAt = 0;
      cloud.workerSession = '';
      return null;
    }
  }
  return null;
}

function clearConflictState(): void {
  cloud.conflictPendingState = null;
  cloud.conflictRemoteState = null;
  cloud.conflictRemoteFingerprint = null;
}

function broadcastTabSync(
  syncedToCloud: boolean,
  fingerprint: string,
  revision = '',
  snapshotState: VeliState = state,
): void {
  try {
    const msg: TabSyncMessage = {
      tabId: TAB_ID,
      sheetId: cloud.sheet?.id ?? null,
      fingerprint,
      revision: revision || cloud.sheet?.revision || '',
      syncedToCloud,
      updatedAt: Date.now(),
      state: snapshotState,
    };
    window.localStorage.setItem(TAB_SYNC_KEY, JSON.stringify(msg));
  } catch {
    // ignore quota / private browsing errors
  }
}

function applyIncomingState(
  nextState: VeliState,
  options: {
    syncedFingerprint?: string | null;
    revision?: string;
    toast?: string;
  } = {},
): void {
  state = normalizeState(nextState);
  ui.lineupSelectedIds = ui.lineupSelectedIds.filter((id) => Boolean(state.players[id]));
  ui.currentDuel = null;
  saveLocalState(state);

  if (options.syncedFingerprint !== undefined) {
    cloud.lastSyncedFingerprint = options.syncedFingerprint;
  }
  if (options.revision && cloud.sheet) {
    cloud.sheet.revision = options.revision;
  }

  renderAll();
  if (options.toast) {
    showToast(options.toast);
  }
}

function handleStorageSyncEvent(e: StorageEvent): void {
  if (e.key !== TAB_SYNC_KEY || !e.newValue) return;
  let msg: TabSyncMessage | null = null;
  try {
    msg = JSON.parse(e.newValue) as TabSyncMessage;
  } catch {
    return;
  }
  if (!msg || msg.tabId === TAB_ID || !msg.state) return;

  const currentSheetId = cloud.sheet?.id ?? null;
  if ((msg.sheetId ?? null) !== currentSheetId) return;

  // Never interrupt an active save, connect, or unresolved conflict banner
  if (cloud.status === 'saving' || cloud.status === 'connecting' || cloud.status === 'conflict') {
    return;
  }

  // If the user is mid-ranking in the modal, defer adopting until they cancel or save
  if (rankSession) {
    cloud.deferredRefresh = true;
    return;
  }

  const localFp = computeStateFingerprint(state);

  // If sibling tab finished saving to Google Sheets, update our baseline fingerprint/revision
  if (msg.syncedToCloud && cloud.sheet) {
    if (msg.revision) cloud.sheet.revision = msg.revision;
    if (msg.fingerprint === localFp) {
      cloud.lastSyncedFingerprint = msg.fingerprint;
      return;
    }
  }

  if (msg.fingerprint !== localFp) {
    applyIncomingState(msg.state, {
      syncedFingerprint: msg.syncedToCloud ? msg.fingerprint : undefined,
      revision: msg.revision,
      toast: 'Synced update from another tab',
    });
  }
}

function isSyncBusyOrConflicted(): boolean {
  return (
    cloud.status === 'saving' ||
    cloud.status === 'connecting' ||
    cloud.status === 'conflict' ||
    cloud.status === 'expired'
  );
}

async function checkForRemoteUpdates(forceCheck = false): Promise<void> {
  if (!cloud.sheet) return;
  if (cloud.remoteCheckInFlight) return;
  if (isSyncBusyOrConflicted()) {
    return;
  }
  if (rankSession) {
    cloud.deferredRefresh = true;
    return;
  }

  const now = Date.now();
  if (!forceCheck && now - cloud.lastRemoteCheckAt < REMOTE_CHECK_MIN_INTERVAL_MS) {
    return;
  }

  cloud.remoteCheckInFlight = true;
  cloud.lastRemoteCheckAt = now;
  const sheetId = cloud.sheet.id;

  try {
    const token = await getValidAccessTokenSilently();
    if (!token || cloud.sheet?.id !== sheetId) return;

    const meta = await getSheetMetadata(token, sheetId);
    if (!cloud.sheet || cloud.sheet.id !== sheetId) return;
    if (isSyncBusyOrConflicted()) return;

    const metaChanged = meta.name !== cloud.sheet.name || meta.canEdit !== cloud.sheet.canEdit;
    const prevRevision = cloud.sheet.revision || '';
    const revisionChanged = Boolean(meta.revision && prevRevision && meta.revision !== prevRevision) || !prevRevision;

    cloud.sheet.name = meta.name;
    cloud.sheet.canEdit = meta.canEdit;
    if (metaChanged) {
      saveSheetMeta(cloud.sheet.id, cloud.sheet.name);
      cloud.status = meta.canEdit ? 'synced' : 'readonly';
    }

    if (revisionChanged || forceCheck) {
      const remote = await readSheetState(token, sheetId);
      // Re-check state guards after awaiting network
      if (!cloud.sheet || cloud.sheet.id !== sheetId) return;
      if (isSyncBusyOrConflicted()) return;
      if (rankSession) {
        cloud.deferredRefresh = true;
        return;
      }

      cloud.sheet.revision = meta.revision || cloud.sheet.revision;
      const localFp = computeStateFingerprint(state);

      if (remote.fingerprint !== localFp) {
        applyIncomingState(remote.state, {
          syncedFingerprint: remote.fingerprint,
          revision: cloud.sheet.revision,
          toast: 'Synced latest changes from Google Sheet',
        });
        broadcastTabSync(true, remote.fingerprint, cloud.sheet.revision);
        return;
      }

      cloud.lastSyncedFingerprint = remote.fingerprint;
    }

    if (metaChanged) {
      renderAll();
    }
  } catch (err: unknown) {
    if (err instanceof GoogleApiError && err.status === 401) {
      cloud.accessToken = null;
      cloud.tokenExpiresAt = 0;
      cloud.status = 'expired';
      renderSyncBar();
    }
    // Other transient network errors on background focus check are ignored quietly
  } finally {
    cloud.remoteCheckInFlight = false;
  }
}

function persistState(): void {
  saveLocalState(state);

  const snapshot: VeliState = JSON.parse(JSON.stringify(state));
  const snapshotFp = computeStateFingerprint(snapshot);

  if (!cloud.sheet || !cloud.sheet.canEdit) {
    broadcastTabSync(false, snapshotFp, '', snapshot);
    return;
  }

  // Do not overwrite the Sheet while a conflict is waiting for user resolution
  if (cloud.status === 'conflict') {
    cloud.conflictPendingState = snapshot;
    renderSyncBar();
    return;
  }

  const sheetId = cloud.sheet.id;
  broadcastTabSync(false, snapshotFp, cloud.sheet.revision || '', snapshot);

  cloud.status = 'saving';
  renderSyncBar();

  cloud.saveQueue = cloud.saveQueue
    .then(async () => {
      if (!cloud.sheet || cloud.sheet.id !== sheetId) return;
      if (cloud.status === 'conflict') {
        cloud.conflictPendingState = snapshot;
        return;
      }
      const token = await getValidAccessTokenSilently();
      if (!token) {
        cloud.status = 'expired';
        cloud.statusMessage = 'Google session expired — reconnect to sync your latest changes.';
        renderSyncBar();
        return;
      }
      const saved = await saveToSheet(token, sheetId, snapshot, {
        expectedFingerprint: cloud.lastSyncedFingerprint,
      });
      if (cloud.sheet?.id === sheetId) {
        cloud.lastSyncedFingerprint = saved.fingerprint;
        if (saved.revision) cloud.sheet.revision = saved.revision;
        cloud.status = 'synced';
        cloud.statusMessage = '';
        renderSyncBar();
        broadcastTabSync(true, saved.fingerprint, saved.revision || cloud.sheet.revision || '', snapshot);
      }
    })
    .catch((err: unknown) => {
      if (err instanceof SheetConflictError) {
        cloud.status = 'conflict';
        cloud.conflictPendingState = snapshot;
        cloud.conflictRemoteState = err.remoteState;
        cloud.conflictRemoteFingerprint = err.remoteFingerprint;
        cloud.statusMessage = 'Sheet updated elsewhere — reload latest or overwrite anyway.';
        renderSyncBar();
        showToast('Sheet updated elsewhere — save paused to prevent overwriting');
        return;
      }
      if (err instanceof GoogleApiError && err.status === 401) {
        cloud.accessToken = null;
        cloud.tokenExpiresAt = 0;
        cloud.status = 'expired';
        cloud.statusMessage = 'Google session expired — sign in again to save.';
      } else {
        cloud.status = 'error';
        cloud.statusMessage = err instanceof Error ? err.message : 'Failed to save to Google Sheet';
      }
      renderSyncBar();
      showToast(cloud.statusMessage);
    });
}

async function handleResolveConflictLoadRemote(): Promise<void> {
  if (!cloud.sheet) return;
  if (cloud.conflictRemoteState && cloud.conflictRemoteFingerprint !== null) {
    const remoteState = cloud.conflictRemoteState;
    const remoteFp = cloud.conflictRemoteFingerprint;
    clearConflictState();
    cloud.status = cloud.sheet.canEdit ? 'synced' : 'readonly';
    cloud.statusMessage = '';
    applyIncomingState(remoteState, {
      syncedFingerprint: remoteFp,
      toast: 'Loaded latest version from Google Sheet',
    });
    broadcastTabSync(true, remoteFp, cloud.sheet.revision || '');
    // Refresh Drive revision metadata in background
    void checkForRemoteUpdates(true);
    return;
  }
  await handleRefreshFromSheet();
}

async function handleResolveConflictForceSave(): Promise<void> {
  if (!cloud.sheet || !cloud.sheet.canEdit) return;
  const sheetId = cloud.sheet.id;
  const snapshot: VeliState = cloud.conflictPendingState
    ? JSON.parse(JSON.stringify(cloud.conflictPendingState))
    : JSON.parse(JSON.stringify(state));

  clearConflictState();
  cloud.status = 'saving';
  cloud.statusMessage = '';
  renderSyncBar();

  try {
    const token = await ensureSignedIn();
    const saved = await saveToSheet(token, sheetId, snapshot, { force: true });
    if (cloud.sheet?.id === sheetId) {
      cloud.lastSyncedFingerprint = saved.fingerprint;
      if (saved.revision) cloud.sheet.revision = saved.revision;
      cloud.status = 'synced';
      cloud.statusMessage = '';
      renderSyncBar();
      broadcastTabSync(true, saved.fingerprint, saved.revision || cloud.sheet.revision || '', snapshot);
      showToast('Saved your version to Google Sheet');
    }
  } catch (err: unknown) {
    if (err instanceof GoogleApiError && err.status === 401) {
      cloud.accessToken = null;
      cloud.tokenExpiresAt = 0;
      cloud.status = 'expired';
      cloud.statusMessage = 'Google session expired — sign in again to save.';
    } else {
      cloud.status = 'error';
      cloud.statusMessage = err instanceof Error ? err.message : 'Failed to save to Google Sheet';
    }
    renderSyncBar();
    showToast(cloud.statusMessage);
  }
}

/* ============================================================
   GOOGLE SHEET ACTIONS
============================================================ */
async function ensureSignedIn(prompt: '' | 'consent' | 'select_account' = ''): Promise<string> {
  const silentToken = await getValidAccessTokenSilently();
  if (silentToken) return silentToken;

  const cfg = getGoogleConfig();

  // If Auth Worker is configured, redirect through Worker to obtain an encrypted refresh token
  if (cfg.authWorkerUrl) {
    startWorkerSignIn(cfg.authWorkerUrl);
    return new Promise(() => {
      // page navigates away to Google OAuth
    });
  }

  if (!cfg.clientId) {
    throw new Error('Add your Google OAuth Client ID in Google Sheet settings first.');
  }
  cloud.status = 'connecting';
  renderSyncBar();
  try {
    const { accessToken, expiresAt } = await signInWithGoogle(cfg.clientId, prompt);
    applyAuthSession({ accessToken, expiresAt, session: '' });
    if (!cloud.sheet) cloud.status = 'local';
    renderSyncBar();
    return accessToken;
  } catch (err) {
    cloud.status = cloud.sheet ? 'expired' : 'local';
    renderSyncBar();
    throw err;
  }
}

async function connectSheetById(sheetId: string, silentIfUnauthorized = false): Promise<boolean> {
  const token = await ensureSignedIn();
  clearConflictState();
  cloud.status = 'connecting';
  renderSyncBar();

  try {
    const { sheet, state: remoteState, fingerprint } = await loadFromSheet(token, sheetId);
    cloud.sheet = sheet;
    cloud.lastSyncedFingerprint = fingerprint;
    cloud.lastRemoteCheckAt = Date.now();
    cloud.deferredRefresh = false;
    cloud.pendingUrlSheetId = null;
    cloud.needsPickerForUrlSheet = false;
    state = remoteState;
    ui.lineupSelectedIds = ui.lineupSelectedIds.filter((id) => Boolean(state.players[id]));
    saveLocalState(state);
    saveSheetMeta(sheet.id, sheet.name);
    setUrlSheetParam(sheet.id);
    cloud.status = sheet.canEdit ? 'synced' : 'readonly';
    cloud.statusMessage = '';
    ui.currentDuel = null;
    renderAll();
    showToast(`Connected to "${sheet.name}"${sheet.canEdit ? '' : ' (View only)'}`);
    return true;
  } catch (err) {
    if (err instanceof GoogleApiError && err.status === 404 && silentIfUnauthorized) {
      cloud.needsPickerForUrlSheet = true;
      cloud.status = 'local';
      renderAll();
      return false;
    }
    if (err instanceof GoogleApiError && err.status === 401) {
      cloud.accessToken = null;
      cloud.tokenExpiresAt = 0;
      cloud.status = 'expired';
      renderSyncBar();
    } else {
      cloud.status = 'error';
      cloud.statusMessage = err instanceof Error ? err.message : 'Could not open Google Sheet';
      renderSyncBar();
    }
    showToast(err instanceof Error ? err.message : 'Could not open Google Sheet');
    return false;
  }
}

async function handleSignInAndAutoConnect(): Promise<void> {
  try {
    await ensureSignedIn();
    const targetId = cloud.pendingUrlSheetId || cloud.sheet?.id || getSavedSheetMeta()?.id || null;
    if (targetId) {
      const opened = await connectSheetById(targetId, true);
      if (opened) {
        if (cloud.status === 'synced' || cloud.status === 'readonly') {
          renderStorageModal();
        }
        return;
      }
    }
    renderStorageModal();
    renderSyncBar();
    showToast('Signed in with Google');
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'Google sign-in canceled');
  }
}

async function handleCreateNewSheet(): Promise<void> {
  try {
    const token = await ensureSignedIn();
    const hasLocalPlayers = Object.keys(state.players).length > 0 && !cloud.sheet;
    const initial = hasLocalPlayers ? state : createEmptyState();
    clearConflictState();
    cloud.status = 'saving';
    renderSyncBar();

    const titleInput = document.getElementById('new-sheet-title') as HTMLInputElement | null;
    const title = titleInput?.value.trim() || 'Veli Volleyball Rankings';
    const { sheet, fingerprint } = await createVeliSheet(token, title, initial);
    cloud.sheet = sheet;
    cloud.lastSyncedFingerprint = fingerprint;
    cloud.lastRemoteCheckAt = Date.now();
    cloud.pendingUrlSheetId = null;
    cloud.needsPickerForUrlSheet = false;
    state = initial;
    saveLocalState(state);
    saveSheetMeta(sheet.id, sheet.name);
    setUrlSheetParam(sheet.id);
    cloud.status = 'synced';
    cloud.statusMessage = '';
    ui.currentDuel = null;
    renderAll();
    closeStorageModal();
    showToast(`Created "${sheet.name}" in your Google Drive`);
  } catch (err) {
    cloud.status = cloud.sheet ? 'error' : 'local';
    renderSyncBar();
    showToast(err instanceof Error ? err.message : 'Failed to create Google Sheet');
  }
}

async function handlePickExistingSheet(): Promise<void> {
  try {
    const cfg = getGoogleConfig();
    const token = await ensureSignedIn();
    const picked = await openSheetPicker(token, cfg.apiKey, cfg.clientId);
    if (!picked) return;
    const ok = await connectSheetById(picked.id, false);
    if (ok) closeStorageModal();
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'Could not open Google Drive Picker');
  }
}

async function handleRefreshFromSheet(): Promise<void> {
  if (!cloud.sheet) return;
  await connectSheetById(cloud.sheet.id, false);
}

function handleDisconnectSheet(): void {
  const cfg = getGoogleConfig();
  if (cfg.authWorkerUrl && cloud.workerSession) {
    void logoutViaWorker(cfg.authWorkerUrl, cloud.workerSession);
  }
  signOutGoogle(cloud.accessToken);
  clearConflictState();
  cloud.accessToken = null;
  cloud.tokenExpiresAt = 0;
  cloud.workerSession = '';
  cloud.sheet = null;
  cloud.lastSyncedFingerprint = null;
  cloud.deferredRefresh = false;
  cloud.status = 'local';
  cloud.statusMessage = '';
  cloud.pendingUrlSheetId = null;
  cloud.needsPickerForUrlSheet = false;
  clearSavedAuthSession();
  clearSavedSheetMeta();
  setUrlSheetParam(null);
  renderAll();
  renderStorageModal();
  showToast('Disconnected Google Sheet — now using local storage');
}

/* ============================================================
   SHELL MOUNT
============================================================ */
function mountApp(): void {
  const root = document.getElementById('app')!;
  root.innerHTML = `
    <header class="site-header">
      <div class="container">
        <div class="header-top">
          <div class="brand">
            <div class="brand-mark" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
                <circle cx="12" cy="12" r="10"></circle>
                <path d="M11.1 7.1a16.55 16.55 0 0 1 10.9 4"></path>
                <path d="M12 12a12.6 12.6 0 0 1-8.7 5"></path>
                <path d="M16.8 13.6a16.55 16.55 0 0 1-9 7.5"></path>
                <path d="M20.7 17a12.8 12.8 0 0 0-8.7-5 13.3 13.3 0 0 1 0-10"></path>
                <path d="M6.3 3.8a16.55 16.55 0 0 0 1.9 11.5"></path>
              </svg>
            </div>
            <h1 class="brand-name">Veli</h1>
          </div>

          <div class="header-actions">
            <button id="btn-storage" type="button" class="sync-pill" title="Google Sheet storage & data">
              <span id="sync-dot" class="sync-dot"></span>
              <span id="sync-label" class="truncate">Local</span>
            </button>
            <button id="btn-theme" type="button" class="btn btn-icon" aria-label="Toggle theme"></button>
            <button id="btn-add-player" type="button" class="btn btn-primary">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
              <span>Rank Player</span>
            </button>
          </div>
        </div>

        <nav class="nav-tabs" role="tablist" aria-label="Main sections">
          <button role="tab" aria-selected="true" data-view="rankings" class="nav-tab">Rankings</button>
          <button role="tab" aria-selected="false" data-view="lineups" class="nav-tab">Lineups</button>
          <button role="tab" aria-selected="false" data-view="duel" class="nav-tab">Quick Duel</button>
          <button role="tab" aria-selected="false" data-view="activity" class="nav-tab">Activity</button>
        </nav>
      </div>
    </header>

    <div id="toast-container" class="toast-container"></div>

    <main class="main-content">
      <div class="container stack-md">
        <div id="cloud-banner" class="hidden"></div>

        <!-- VIEW 1: RANKINGS -->
        <section id="view-rankings" class="stack-md">
          <div class="card card-pad">
            <div class="pill-strip" role="group" aria-label="Ranking dimension">
              <button data-dim="overall" type="button" class="pill-btn dim-switch active">Overall</button>
              <button data-dim="passing" type="button" class="pill-btn dim-switch">Passing</button>
              <button data-dim="hitting" type="button" class="pill-btn dim-switch">Hitting</button>
              <button data-dim="serving" type="button" class="pill-btn dim-switch">Serving</button>
              <button data-dim="blocking" type="button" class="pill-btn dim-switch">Blocking</button>
              <button data-dim="setting" type="button" class="pill-btn dim-switch">Setting</button>
            </div>
            <div class="filter-row">
              <div class="search-wrap">
                <svg class="search-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
                <input id="search-input" type="text" class="input input-search" placeholder="Search player..." />
              </div>
              <select id="filter-tier" class="select select-compact" aria-label="Filter by category">
                <option value="ALL">All</option>
                <option value="elite">Good</option>
                <option value="solid">Okay</option>
                <option value="developing">Bad</option>
              </select>
            </div>
          </div>

          <div id="rankings-list" class="stack-md"></div>
        </section>

        <!-- VIEW 2: LINEUPS -->
        <section id="view-lineups" class="hidden stack-md">
          <div class="card card-pad-lg stack-sm">
            <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;">
              <div>
                <h2 style="margin:0;font-size:16px;font-weight:800;">Lineup Builder</h2>
                <p id="lineup-selected-count" class="helper-text tabular" style="margin:2px 0 0;">0 selected (pick 6 or 7)</p>
              </div>
              <button id="btn-clear-lineup" type="button" class="btn btn-ghost btn-sm hidden">Clear</button>
            </div>
            <div id="lineup-picker"></div>
          </div>

          <div id="lineup-results"></div>
        </section>

        <!-- VIEW 3: QUICK DUEL -->
        <section id="view-duel" class="hidden">
          <div class="card card-pad-lg stack-md">
            <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;">
              <h2 style="margin:0;font-size:16px;font-weight:800;">Quick Duel</h2>
              <div class="pill-strip">
                <button data-duel-dim="mixed" type="button" class="pill-btn duel-dim-btn active">Mixed</button>
                <button data-duel-dim="passing" type="button" class="pill-btn duel-dim-btn">Passing</button>
                <button data-duel-dim="hitting" type="button" class="pill-btn duel-dim-btn">Hitting</button>
                <button data-duel-dim="serving" type="button" class="pill-btn duel-dim-btn">Serving</button>
                <button data-duel-dim="blocking" type="button" class="pill-btn duel-dim-btn">Blocking</button>
                <button data-duel-dim="setting" type="button" class="pill-btn duel-dim-btn">Setting</button>
              </div>
            </div>
            <div id="duel-arena"></div>
          </div>
        </section>

        <!-- VIEW 3: ACTIVITY -->
        <section id="view-activity" class="hidden">
          <div class="card card-pad-lg stack-sm">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <h2 style="margin:0;font-size:16px;font-weight:800;">Activity</h2>
              <span id="activity-count" class="helper-text tabular"></span>
            </div>
            <div id="activity-list" class="list-divide"></div>
          </div>
        </section>

        <footer class="site-footer">
          Veli · Your rankings stay in your browser or your own Google Sheet · <a href="/privacy.html">Privacy</a>
        </footer>
      </div>
    </main>

    <!-- MODAL: SIMULTANEOUS 5-DIMENSION RANKING -->
    <div id="modal-rank" class="hidden modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="rank-modal-title">
      <div class="modal-panel">
        <div class="modal-head">
          <div style="min-width:0;">
            <h2 id="rank-modal-title" class="modal-title truncate">Rank Player</h2>
            <p id="rank-modal-subtitle" class="modal-sub truncate">Rank Passing, Hitting, Serving, Blocking &amp; Setting at the same time</p>
          </div>
          <button id="btn-close-rank-modal" type="button" class="btn btn-ghost btn-icon" aria-label="Close modal">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
          </button>
        </div>

        <div class="modal-body stack-md">
          <div>
            <label for="rank-inp-name" class="field-label">Player Name</label>
            <input id="rank-inp-name" type="text" class="input" placeholder="e.g. Alex Rivera" />
          </div>
          <div id="rank-stack" class="stack-sm"></div>
        </div>

        <div class="modal-foot">
          <div id="rank-footer-status" class="helper-text"></div>
          <div style="display:flex;gap:8px;margin-left:auto;">
            <button id="btn-cancel-rank" type="button" class="btn">Cancel</button>
            <button id="btn-save-rank" type="button" class="btn btn-primary">Save Rankings</button>
          </div>
        </div>
      </div>
    </div>

    <!-- MODAL: PLAYER DETAIL -->
    <div id="modal-player" class="hidden modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="player-modal-title">
      <div class="modal-panel modal-panel-sm">
        <div class="modal-head">
          <h2 id="player-modal-title" class="modal-title truncate">Player</h2>
          <button id="btn-close-player-modal" type="button" class="btn btn-ghost btn-icon" aria-label="Close profile">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
          </button>
        </div>
        <div id="player-modal-body" class="modal-body"></div>
      </div>
    </div>

    <!-- MODAL: GOOGLE SHEETS STORAGE & DATA -->
    <div id="modal-storage" class="hidden modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="storage-modal-title">
      <div class="modal-panel modal-panel-sm">
        <div class="modal-head">
          <div>
            <h2 id="storage-modal-title" class="modal-title">Google Sheet &amp; Data</h2>
            <p class="modal-sub">Manage private Google Sheet sync or local backups</p>
          </div>
          <button id="btn-close-storage-modal" type="button" class="btn btn-ghost btn-icon" aria-label="Close storage modal">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
          </button>
        </div>
        <div id="storage-modal-body" class="modal-body"></div>
      </div>
    </div>
  `;

  renderThemeIcon();
  wireGlobalEvents();
}

/* ============================================================
   RENDER: SYNC BAR & CONTEXT BANNERS
============================================================ */
function renderSyncBar(): void {
  const dot = document.getElementById('sync-dot');
  const label = document.getElementById('sync-label');
  const addBtn = document.getElementById('btn-add-player') as HTMLButtonElement | null;
  if (!dot || !label) return;

  dot.className = `sync-dot ${cloud.status}`;

  if (cloud.status === 'synced' && cloud.sheet) {
    label.textContent = cloud.sheet.name;
  } else if (cloud.status === 'readonly' && cloud.sheet) {
    label.textContent = `${cloud.sheet.name} (View)`;
  } else if (cloud.status === 'saving') {
    label.textContent = 'Saving…';
  } else if (cloud.status === 'connecting') {
    label.textContent = 'Connecting…';
  } else if (cloud.status === 'conflict') {
    label.textContent = 'Conflict';
  } else if (cloud.status === 'expired') {
    label.textContent = 'Reconnect';
  } else if (cloud.status === 'error') {
    label.textContent = 'Sync Error';
  } else {
    label.textContent = 'Google Sheet';
  }

  if (addBtn) {
    addBtn.classList.toggle('hidden', isReadOnly());
  }

  renderCloudBanner();
}

function renderCloudBanner(): void {
  const banner = document.getElementById('cloud-banner');
  if (!banner) return;

  const savedMeta = getSavedSheetMeta();
  const cfg = getGoogleConfig();

  if (cloud.status === 'conflict' && cloud.sheet) {
    banner.className = 'banner banner-warning';
    banner.innerHTML = `
      <div class="banner-text">
        <strong>Sheet updated elsewhere.</strong> Your latest edit wasn't saved to avoid overwriting newer changes in "${esc(cloud.sheet.name)}".
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;">
        <button id="banner-conflict-load" type="button" class="btn btn-primary btn-sm">Load Latest Sheet</button>
        <button id="banner-conflict-overwrite" type="button" class="btn btn-danger btn-sm">Overwrite Anyway</button>
      </div>
    `;
    banner.querySelector('#banner-conflict-load')?.addEventListener('click', () => {
      void handleResolveConflictLoadRemote();
    });
    banner.querySelector('#banner-conflict-overwrite')?.addEventListener('click', () => {
      void handleResolveConflictForceSave();
    });
    return;
  }

  if (cloud.status === 'expired' && cloud.sheet) {
    banner.className = 'banner';
    banner.innerHTML = `
      <div class="banner-text"><strong>Session expired.</strong> Reconnect Google to keep syncing changes to "${esc(cloud.sheet.name)}".</div>
      <button id="banner-reconnect" type="button" class="btn btn-primary btn-sm">Reconnect Google</button>
    `;
    banner.querySelector('#banner-reconnect')?.addEventListener('click', () => {
      void handleSignInAndAutoConnect();
    });
    return;
  }

  if (cloud.needsPickerForUrlSheet) {
    banner.className = 'banner';
    banner.innerHTML = `
      <div class="banner-text"><strong>Open shared sheet:</strong> Select the shared Veli sheet once under <strong>Shared with me</strong> in Google's file picker.</div>
      <button id="banner-open-picker" type="button" class="btn btn-primary btn-sm">Open File Picker</button>
    `;
    banner.querySelector('#banner-open-picker')?.addEventListener('click', () => {
      void handlePickExistingSheet();
    });
    return;
  }

  if (cloud.pendingUrlSheetId && !cloud.sheet) {
    banner.className = 'banner';
    banner.innerHTML = `
      <div class="banner-text"><strong>Shared Veli sheet link detected.</strong> Sign in with Google to open it.</div>
      <button id="banner-signin-link" type="button" class="btn btn-primary btn-sm">Sign in with Google</button>
    `;
    banner.querySelector('#banner-signin-link')?.addEventListener('click', () => {
      void handleSignInAndAutoConnect();
    });
    return;
  }

  if (!cloud.sheet && savedMeta && cfg.clientId) {
    banner.className = 'banner';
    banner.innerHTML = `
      <div class="banner-text">Resume syncing with <strong>${esc(savedMeta.name)}</strong> in Google Drive.</div>
      <div style="display:flex;gap:6px;">
        <button id="banner-resume-sheet" type="button" class="btn btn-primary btn-sm">Reconnect</button>
        <button id="banner-dismiss-saved" type="button" class="btn btn-ghost btn-sm">Stay Local</button>
      </div>
    `;
    banner.querySelector('#banner-resume-sheet')?.addEventListener('click', () => {
      void handleSignInAndAutoConnect();
    });
    banner.querySelector('#banner-dismiss-saved')?.addEventListener('click', () => {
      clearSavedSheetMeta();
      renderCloudBanner();
    });
    return;
  }

  if (cloud.sheet && !cloud.sheet.canEdit) {
    banner.className = 'banner';
    banner.innerHTML = `
      <div class="banner-text"><strong>View-only mode</strong> — you have Viewer permission on "${esc(cloud.sheet.name)}".</div>
      <button id="banner-refresh-ro" type="button" class="btn btn-sm">Refresh</button>
    `;
    banner.querySelector('#banner-refresh-ro')?.addEventListener('click', () => {
      void handleRefreshFromSheet();
    });
    return;
  }

  banner.className = 'hidden';
  banner.innerHTML = '';
}

/* ============================================================
   RENDER: ALL VIEWS
============================================================ */
function renderAll(): void {
  const stats = computeAllStats(state);
  renderSyncBar();
  renderDimensionPills();
  if (ui.view === 'rankings') renderRankings(stats);
  if (ui.view === 'lineups') renderLineups(stats);
  if (ui.view === 'duel') renderDuel(stats);
  if (ui.view === 'activity') renderActivity();
}

function renderDimensionPills(): void {
  document.querySelectorAll<HTMLButtonElement>('.dim-switch').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.dim === ui.dimension);
  });
}

function matchesFilters(name: string, tierForView: TierKey | null): boolean {
  if (ui.tier !== 'ALL' && tierForView !== ui.tier) return false;
  if (ui.search.trim()) {
    const q = ui.search.trim().toLowerCase();
    if (!name.toLowerCase().includes(q)) return false;
  }
  return true;
}

function renderRankings(stats: AllStats): void {
  const container = document.getElementById('rankings-list')!;
  const totalPlayers = Object.keys(state.players).length;

  if (totalPlayers === 0) {
    container.innerHTML = `
      <div class="card empty-box">
        <div class="empty-title">Your Veli board is empty</div>
        <p class="empty-sub">
          Rank players across Passing, Hitting, Serving, Blocking, and Setting — or connect a private Google Sheet to sync across devices.
        </p>
        <div style="display:flex;flex-wrap:wrap;justify-content:center;gap:8px;">
          ${!isReadOnly() ? `<button id="empty-add-btn" type="button" class="btn btn-primary">+ Rank First Player</button>` : ''}
          ${!cloud.sheet ? `<button id="empty-google-btn" type="button" class="btn">Connect Google Sheet</button>` : ''}
          ${!isReadOnly() ? `<button id="empty-sample-btn" type="button" class="btn btn-ghost">Try Sample Players</button>` : ''}
        </div>
      </div>
    `;
    container.querySelector('#empty-add-btn')?.addEventListener('click', () => openRankModal(null));
    container.querySelector('#empty-google-btn')?.addEventListener('click', () => openStorageModal());
    container.querySelector('#empty-sample-btn')?.addEventListener('click', () => {
      state = createSampleState();
      persistState();
      renderAll();
      showToast('Loaded 8 sample players');
    });
    return;
  }

  if (ui.dimension === 'overall') {
    const items = stats.overallList.filter((item) => matchesFilters(item.player.name, item.overallTier));
    if (!items.length) {
      container.innerHTML = `<div class="card empty-box helper-text">No players match your filter.</div>`;
      return;
    }
    container.innerHTML = `
      <div class="card list-divide">
        ${items.map((item) => renderOverallRowHtml(item)).join('')}
      </div>
    `;
  } else {
    const dim = ui.dimension;
    const dimMap = stats.byDim[dim];
    const sections: string[] = [];

    for (const tierKey of TIER_ORDER) {
      if (ui.tier !== 'ALL' && ui.tier !== tierKey) continue;
      const filtered = state.rankings[dim][tierKey]
        .map((id) => stats.overallMap[id])
        .filter((item): item is PlayerOverallItem => Boolean(item) && matchesFilters(item.player.name, tierKey));

      if (!filtered.length) continue;
      const cfg = TIERS[tierKey];
      sections.push(`
        <div class="card">
          <div class="section-head ${cfg.bgClass}">
            <span class="section-label ${cfg.textClass}">${cfg.label}</span>
            <span class="section-count tabular">${filtered.length}</span>
          </div>
          <div class="list-divide">
            ${filtered.map((item) => renderSingleDimRowHtml(item, dim)).join('')}
          </div>
        </div>
      `);
    }

    if (ui.tier === 'ALL') {
      const unranked = Object.values(state.players).filter((p) => !dimMap[p.id] && matchesFilters(p.name, null));
      if (unranked.length) {
        sections.push(`
          <div class="card">
            <div class="section-head" style="background:var(--surface-subtle);">
              <span class="section-label" style="color:var(--text-muted);">Unranked in ${DIM_META[dim].label}</span>
              <span class="section-count tabular">${unranked.length}</span>
            </div>
            <div class="list-divide">
              ${unranked
                .map(
                  (p) => `
                <div class="player-row player-row-single" data-open-player="${esc(p.id)}" role="button" tabindex="0">
                  <div class="player-ident">
                    <div class="avatar">${esc(getInitials(p.name))}</div>
                    <div class="player-name truncate">${esc(p.name)}</div>
                  </div>
                  ${
                    !isReadOnly()
                      ? `<button type="button" data-rank-player="${esc(p.id)}" class="btn btn-primary btn-sm">Rank</button>`
                      : `<span class="helper-text">—</span>`
                  }
                </div>
              `,
                )
                .join('')}
            </div>
          </div>
        `);
      }
    }

    container.innerHTML = sections.length
      ? sections.join('')
      : `<div class="card empty-box helper-text">No players match your filter.</div>`;
  }

  container.querySelectorAll<HTMLElement>('[data-open-player]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      openPlayerModal(el.dataset.openPlayer!);
    });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openPlayerModal(el.dataset.openPlayer!);
      }
    });
  });

  container.querySelectorAll<HTMLButtonElement>('[data-rank-player]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openRankModal(btn.dataset.rankPlayer!);
    });
  });
}

function renderOverallRowHtml(item: PlayerOverallItem): string {
  const p = item.player;
  const miniCells = DIM_ORDER.map((d) => {
    const st = item.dims[d];
    const cls = st ? TIERS[st.tier].textClass : 'helper-text';
    return `
      <div class="mini-skill">
        <span class="mini-skill-val tabular ${cls}">${st ? formatScore(st.score) : '—'}</span>
        <span class="mini-skill-lbl">${DIM_META[d].short}</span>
      </div>
    `;
  }).join('');

  return `
    <div data-open-player="${esc(p.id)}" role="button" tabindex="0" class="player-row">
      <div class="player-row-top">
        <div class="player-ident">
          <div class="rank-num tabular">${item.overallRank ? '#' + item.overallRank : '—'}</div>
          <div class="avatar">${esc(getInitials(p.name))}</div>
          <div class="player-name truncate">${esc(p.name)}</div>
        </div>
        <div class="score-ring mobile-ring ${tierRingClass(item.overallTier)}">${formatScore(item.overallScore)}</div>
      </div>

      <div class="mini-skills-wrap">
        <div class="mini-skills-grid">${miniCells}</div>
        <div class="score-ring desktop-ring ${tierRingClass(item.overallTier)}">${formatScore(item.overallScore)}</div>
      </div>
    </div>
  `;
}

function renderSingleDimRowHtml(item: PlayerOverallItem, dim: DimensionKey): string {
  const p = item.player;
  const st = item.dims[dim]!;
  return `
    <div data-open-player="${esc(p.id)}" role="button" tabindex="0" class="player-row player-row-single">
      <div class="player-ident">
        <div class="rank-num tabular">#${st.rank}</div>
        <div class="avatar">${esc(getInitials(p.name))}</div>
        <div class="player-name truncate">${esc(p.name)}</div>
      </div>
      <div class="score-ring ${tierRingClass(st.tier)}">${formatScore(st.score)}</div>
    </div>
  `;
}

/* ============================================================
   SIMULTANEOUS 5-DIMENSION RANKING MODAL
============================================================ */
function openRankModal(existingPlayerId: string | null): void {
  if (isReadOnly()) {
    showToast('This shared sheet is view-only');
    return;
  }

  const existing = existingPlayerId ? state.players[existingPlayerId] : null;
  const stats = computeAllStats(state);

  const slots = {} as Record<DimensionKey, RankSlot>;
  for (const d of DIM_ORDER) {
    slots[d] = {
      status: 'idle',
      existingStat: existing ? stats.byDim[d][existing.id] || null : null,
      tier: null,
      pool: [],
      lo: 0,
      hi: 0,
      mid: 0,
      insertIndex: null,
      undoStack: [],
      comparisonsMade: 0,
    };
  }

  rankSession = {
    playerId: existing ? existing.id : null,
    name: existing ? existing.name : '',
    slots,
  };

  document.getElementById('rank-modal-title')!.textContent = existing ? `Rank ${existing.name}` : 'Rank Player';
  const nameInput = document.getElementById('rank-inp-name') as HTMLInputElement;
  nameInput.value = rankSession.name;

  document.getElementById('modal-rank')!.classList.remove('hidden');
  renderRankStack();
  if (!existing) nameInput.focus();
}

function closeRankModal(): void {
  rankSession = null;
  document.getElementById('modal-rank')!.classList.add('hidden');
  if (cloud.deferredRefresh) {
    cloud.deferredRefresh = false;
    if (cloud.sheet) {
      void checkForRemoteUpdates(true);
    } else {
      const latest = loadLocalState();
      if (computeStateFingerprint(latest) !== computeStateFingerprint(state)) {
        applyIncomingState(latest, { toast: 'Synced update from another tab' });
      }
    }
  }
}

function selectSlotTier(dim: DimensionKey, tierKey: TierKey): void {
  if (!rankSession) return;
  const slot = rankSession.slots[dim];
  const pool = state.rankings[dim][tierKey].filter((id) => id !== rankSession!.playerId);

  slot.tier = tierKey;
  slot.pool = pool;
  slot.undoStack = [];
  slot.comparisonsMade = 0;

  if (pool.length === 0) {
    slot.lo = 0;
    slot.hi = 0;
    slot.mid = 0;
    slot.insertIndex = 0;
    slot.status = 'done';
  } else {
    slot.lo = 0;
    slot.hi = pool.length;
    slot.mid = Math.floor((slot.lo + slot.hi) / 2);
    slot.insertIndex = null;
    slot.status = 'comparing';
  }
  renderRankStack();
}

function clearSlot(dim: DimensionKey): void {
  if (!rankSession) return;
  const slot = rankSession.slots[dim];
  slot.status = 'idle';
  slot.tier = null;
  slot.pool = [];
  slot.lo = 0;
  slot.hi = 0;
  slot.mid = 0;
  slot.insertIndex = null;
  slot.undoStack = [];
  slot.comparisonsMade = 0;
  renderRankStack();
}

function stepSlotComparison(dim: DimensionKey, choice: 'new' | 'opp' | 'tie'): void {
  if (!rankSession) return;
  const slot = rankSession.slots[dim];
  if (slot.status !== 'comparing') return;

  slot.undoStack.push({
    lo: slot.lo,
    hi: slot.hi,
    mid: slot.mid,
    comparisonsMade: slot.comparisonsMade,
  });
  slot.comparisonsMade++;

  if (choice === 'tie') {
    slot.insertIndex = slot.mid;
    slot.status = 'done';
  } else if (choice === 'new') {
    slot.hi = slot.mid;
    if (slot.lo >= slot.hi) {
      slot.insertIndex = slot.lo;
      slot.status = 'done';
    } else {
      slot.mid = Math.floor((slot.lo + slot.hi) / 2);
    }
  } else {
    slot.lo = slot.mid + 1;
    if (slot.lo >= slot.hi) {
      slot.insertIndex = slot.lo;
      slot.status = 'done';
    } else {
      slot.mid = Math.floor((slot.lo + slot.hi) / 2);
    }
  }
  renderRankStack();
}

function undoSlotComparison(dim: DimensionKey): void {
  if (!rankSession) return;
  const slot = rankSession.slots[dim];
  const prev = slot.undoStack.pop();
  if (!prev) return;
  slot.lo = prev.lo;
  slot.hi = prev.hi;
  slot.mid = prev.mid;
  slot.comparisonsMade = prev.comparisonsMade;
  slot.insertIndex = null;
  slot.status = 'comparing';
  renderRankStack();
}

function previewSlotPlacement(dim: DimensionKey, slot: RankSlot): { rank: number; score: number } {
  let rankBefore = 0;
  for (const t of TIER_ORDER) {
    if (t === slot.tier) break;
    rankBefore += state.rankings[dim][t].filter((id) => id !== rankSession?.playerId).length;
  }
  const idx = slot.insertIndex ?? 0;
  const rank = rankBefore + idx + 1;
  const score = computeScoreForIndex(slot.tier!, idx, slot.pool.length + 1);
  return { rank, score };
}

function updateLivePlayerLabels(): void {
  if (!rankSession) return;
  const displayName = rankSession.name.trim() || 'New Player';
  document.querySelectorAll('.live-player-name').forEach((el) => {
    el.textContent = displayName;
  });
  updateRankFooter();
}

function updateRankFooter(): void {
  if (!rankSession) return;
  const statusEl = document.getElementById('rank-footer-status')!;
  const saveBtn = document.getElementById('btn-save-rank') as HTMLButtonElement;

  let doneCount = 0;
  let comparingCount = 0;
  for (const d of DIM_ORDER) {
    const s = rankSession.slots[d].status;
    if (s === 'done') doneCount++;
    else if (s === 'comparing') comparingCount++;
  }

  const hasName = Boolean(rankSession.name.trim());
  const isExisting = Boolean(rankSession.playerId);

  if (comparingCount > 0) {
    statusEl.textContent = `${doneCount} locked · ${comparingCount} comparison${comparingCount > 1 ? 's' : ''} left`;
  } else if (doneCount > 0) {
    statusEl.textContent = `${doneCount} of ${DIM_ORDER.length} skills ready`;
  } else if (isExisting) {
    statusEl.textContent = 'Tap Bad, Okay, or Good on any skill to re-rank';
  } else {
    statusEl.textContent = 'Tap Bad, Okay, or Good on any skill to rank';
  }

  saveBtn.disabled = !(hasName && comparingCount === 0 && (doneCount > 0 || isExisting));
  saveBtn.textContent =
    doneCount > 0
      ? `Save (${doneCount} ${doneCount === 1 ? 'skill' : 'skills'})`
      : isExisting
        ? 'Save Name'
        : 'Save Rankings';
}

function tierActiveClass(tier: TierKey): string {
  if (tier === 'elite') return 'active-good';
  if (tier === 'solid') return 'active-okay';
  return 'active-bad';
}

function renderRankStack(): void {
  if (!rankSession) return;
  const stack = document.getElementById('rank-stack')!;
  const stats = computeAllStats(state);
  const displayName = rankSession.name.trim() || 'New Player';

  stack.innerHTML = DIM_ORDER.map((dim) => {
    const meta = DIM_META[dim];
    const slot = rankSession!.slots[dim];

    const tierButtons = TIER_PICKER_ORDER.map((tKey) => {
      const cfg = TIERS[tKey];
      const activeCls = slot.tier === tKey ? tierActiveClass(tKey) : '';
      return `
        <button type="button" data-slot-dim="${dim}" data-slot-tier="${tKey}" class="tier-btn ${activeCls}">
          ${cfg.label}
        </button>
      `;
    }).join('');

    let bodyHtml = '';

    if (slot.status === 'comparing') {
      const oppId = slot.pool[slot.mid];
      const opp = state.players[oppId];
      const oppStat = stats.byDim[dim][oppId];
      const remaining = Math.max(1, Math.ceil(Math.log2(slot.hi - slot.lo + 1)));

      bodyHtml = `
        <div class="slot-expand stack-sm">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;">
            <strong>${meta.prompt}</strong>
            <span class="helper-text tabular">~${remaining} pick${remaining === 1 ? '' : 's'} left</span>
          </div>

          <div class="matchup-grid">
            <button type="button" data-cmp-dim="${dim}" data-cmp-choice="new" class="matchup-btn">
              <div style="min-width:0;">
                <div class="helper-text">Ranking</div>
                <div class="live-player-name truncate" style="font-size:14px;font-weight:700;">${esc(displayName)}</div>
              </div>
            </button>

            <button type="button" data-cmp-dim="${dim}" data-cmp-choice="opp" class="matchup-btn">
              <div style="min-width:0;">
                <div class="helper-text tabular">#${oppStat.rank} · ${formatScore(oppStat.score)}</div>
                <div class="truncate" style="font-size:14px;font-weight:700;">${esc(opp.name)}</div>
              </div>
            </button>
          </div>

          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <button type="button" data-undo-dim="${dim}" ${slot.undoStack.length === 0 ? 'disabled' : ''} class="btn btn-sm">Undo</button>
            <button type="button" data-cmp-dim="${dim}" data-cmp-choice="tie" class="btn btn-sm">
              Too close (next to ${esc(opp.name.split(' ')[0])})
            </button>
          </div>
        </div>
      `;
    } else if (slot.status === 'done') {
      const preview = previewSlotPlacement(dim, slot);
      const cfg = TIERS[slot.tier!];
      bodyHtml = `
        <div class="slot-expand" style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
          <div style="display:flex;align-items:center;gap:10px;">
            <div class="score-ring score-ring-sm ${cfg.ringClass}">${formatScore(preview.score)}</div>
            <div style="font-size:12.5px;">
              <strong>Placed #${preview.rank}</strong>
              <span class="${cfg.textClass}" style="font-weight:700;"> · ${cfg.label}</span>
            </div>
          </div>
          <div style="display:flex;gap:6px;">
            ${slot.undoStack.length > 0 ? `<button type="button" data-undo-dim="${dim}" class="btn btn-sm">Undo</button>` : ''}
            <button type="button" data-clear-dim="${dim}" class="btn btn-ghost btn-sm">Reset</button>
          </div>
        </div>
      `;
    } else if (slot.existingStat) {
      const cur = slot.existingStat;
      bodyHtml = `
        <div class="slot-hint">
          Currently <strong class="tabular ${TIERS[cur.tier].textClass}">${formatScore(cur.score)}</strong> (#${cur.rank} · ${TIERS[cur.tier].label})
        </div>
      `;
    }

    return `
      <div class="skill-slot">
        <div class="skill-slot-top">
          <span class="dim-badge ${meta.badgeClass}">${meta.label}</span>
          <div class="tier-btn-group">${tierButtons}</div>
        </div>
        ${bodyHtml}
      </div>
    `;
  }).join('');

  stack.querySelectorAll<HTMLButtonElement>('[data-slot-tier]').forEach((btn) => {
    btn.addEventListener('click', () =>
      selectSlotTier(btn.dataset.slotDim as DimensionKey, btn.dataset.slotTier as TierKey),
    );
  });
  stack.querySelectorAll<HTMLButtonElement>('[data-cmp-choice]').forEach((btn) => {
    btn.addEventListener('click', () =>
      stepSlotComparison(
        btn.dataset.cmpDim as DimensionKey,
        btn.dataset.cmpChoice as 'new' | 'opp' | 'tie',
      ),
    );
  });
  stack.querySelectorAll<HTMLButtonElement>('[data-undo-dim]').forEach((btn) => {
    btn.addEventListener('click', () => undoSlotComparison(btn.dataset.undoDim as DimensionKey));
  });
  stack.querySelectorAll<HTMLButtonElement>('[data-clear-dim]').forEach((btn) => {
    btn.addEventListener('click', () => clearSlot(btn.dataset.clearDim as DimensionKey));
  });

  updateRankFooter();
}

function commitRankSession(): void {
  if (!rankSession) return;
  const name = rankSession.name.trim();
  if (!name) return;
  if (DIM_ORDER.some((d) => rankSession!.slots[d].status === 'comparing')) return;

  let pid = rankSession.playerId;
  const isNew = !pid;
  if (isNew) {
    pid = 'p_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    state.players[pid] = { id: pid, name, createdAt: Date.now() };
  } else {
    state.players[pid!].name = name;
  }

  const committedDims: DimensionKey[] = [];
  for (const dim of DIM_ORDER) {
    const slot = rankSession.slots[dim];
    if (slot.status === 'done' && slot.tier && slot.insertIndex !== null) {
      removePlayerFromDimension(state, pid!, dim);
      state.rankings[dim][slot.tier].splice(slot.insertIndex, 0, pid!);
      committedDims.push(dim);
    }
  }

  if (committedDims.length === 1) {
    const d = committedDims[0];
    const st = computeDimensionStats(state, d)[pid!];
    addHistory(
      state,
      `${isNew ? 'Ranked' : 'Re-ranked'} ${name} #${st.rank} in ${DIM_META[d].label} (${formatScore(st.score)})`,
      d,
      pid!,
    );
  } else if (committedDims.length > 1) {
    const labels = committedDims.map((d) => DIM_META[d].label).join(', ');
    addHistory(
      state,
      `${isNew ? 'Ranked' : 'Updated'} ${name} in ${committedDims.length === DIM_ORDER.length ? 'all 5 skills' : labels}`,
      'overall',
      pid!,
    );
  }

  cloud.deferredRefresh = false;
  persistState();
  closeRankModal();
  renderAll();
  showToast(
    committedDims.length
      ? `Saved ${name} (${committedDims.length} ${committedDims.length === 1 ? 'skill' : 'skills'})`
      : `Updated ${name}`,
  );
}

/* ============================================================
   RENDER: QUICK DUEL
============================================================ */
function renderDuel(stats: AllStats): void {
  document.querySelectorAll<HTMLButtonElement>('.duel-dim-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.duelDim === ui.duelDim);
  });

  const arena = document.getElementById('duel-arena')!;

  if (isReadOnly()) {
    arena.innerHTML = `<div class="empty-box helper-text">Quick Duel is disabled on view-only shared sheets.</div>`;
    return;
  }

  if (
    !ui.currentDuel ||
    !stats.byDim[ui.currentDuel.dim][ui.currentDuel.leftId] ||
    !stats.byDim[ui.currentDuel.dim][ui.currentDuel.rightId] ||
    (ui.duelDim !== 'mixed' && ui.currentDuel.dim !== ui.duelDim)
  ) {
    ui.currentDuel = pickNextDuel(state, ui.duelDim, ui.lastDuelKey);
    ui.lastDuelKey = ui.currentDuel ? ui.currentDuel.key : null;
  }

  if (!ui.currentDuel) {
    arena.innerHTML = `<div class="empty-box helper-text">Rank at least 2 players in this skill to start dueling.</div>`;
    return;
  }

  const { dim, leftId, rightId } = ui.currentDuel;
  const leftP = state.players[leftId];
  const rightP = state.players[rightId];
  const leftSt = stats.byDim[dim][leftId];
  const rightSt = stats.byDim[dim][rightId];
  const meta = DIM_META[dim];

  arena.innerHTML = `
    <div class="stack-md">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <div style="display:flex;align-items:center;gap:8px;">
          <span class="dim-badge ${meta.badgeClass}">${meta.label}</span>
          <strong style="font-size:14px;">${meta.prompt}</strong>
        </div>
        <span class="helper-text tabular">Duels: <strong style="color:var(--text);">${ui.duelStreak}</strong></span>
      </div>

      <div class="matchup-grid matchup-grid-duel">
        ${renderDuelCard(leftP.name, leftSt, 'left')}
        ${renderDuelCard(rightP.name, rightSt, 'right')}
      </div>

      <div style="display:flex;justify-content:flex-end;">
        <button id="btn-skip-duel" type="button" class="btn btn-sm">Skip</button>
      </div>
    </div>
  `;

  arena.querySelector('[data-duel-side="left"]')?.addEventListener('click', () => resolveDuel(leftId, rightId, dim));
  arena.querySelector('[data-duel-side="right"]')?.addEventListener('click', () => resolveDuel(rightId, leftId, dim));
  arena.querySelector('#btn-skip-duel')?.addEventListener('click', () => {
    ui.currentDuel = pickNextDuel(state, ui.duelDim, ui.lastDuelKey);
    ui.lastDuelKey = ui.currentDuel ? ui.currentDuel.key : null;
    renderDuel(computeAllStats(state));
  });
}

function renderDuelCard(name: string, stat: DimensionStat, side: 'left' | 'right'): string {
  return `
    <button type="button" data-duel-side="${side}" class="matchup-btn" style="padding:14px;">
      <div class="player-ident">
        <div class="avatar">${esc(getInitials(name))}</div>
        <div class="player-name truncate">${esc(name)}</div>
      </div>
      <div style="display:flex;flex-direction:column;align-items:flex-end;flex-shrink:0;">
        <div class="score-ring score-ring-sm ${tierRingClass(stat.tier)}">${formatScore(stat.score)}</div>
        <span class="helper-text tabular" style="margin-top:3px;">#${stat.rank}</span>
      </div>
    </button>
  `;
}

function resolveDuel(winnerId: string, loserId: string, dim: DimensionKey): void {
  const before = computeDimensionStats(state, dim);
  const wB = before[winnerId];
  const lB = before[loserId];
  ui.duelStreak++;

  if (wB.rank < lB.rank) {
    showToast(`Confirmed: ${state.players[winnerId].name} stays #${wB.rank} in ${DIM_META[dim].label}`);
  } else {
    removePlayerFromDimension(state, winnerId, dim);
    const loserIdx = state.rankings[dim][lB.tier].indexOf(loserId);
    state.rankings[dim][lB.tier].splice(Math.max(0, loserIdx), 0, winnerId);
    const after = computeDimensionStats(state, dim)[winnerId];
    const msg = `${state.players[winnerId].name} moved #${wB.rank} → #${after.rank} in ${DIM_META[dim].label}`;
    addHistory(state, msg, dim, winnerId);
    persistState();
    showToast(msg);
  }

  ui.currentDuel = pickNextDuel(state, ui.duelDim, ui.lastDuelKey);
  ui.lastDuelKey = ui.currentDuel ? ui.currentDuel.key : null;
  renderDuel(computeAllStats(state));
}

/* ============================================================
   RENDER: ACTIVITY
============================================================ */
function renderActivity(): void {
  const list = document.getElementById('activity-list')!;
  document.getElementById('activity-count')!.textContent = `${state.history.length}`;

  if (!state.history.length) {
    list.innerHTML = `<div class="empty-box helper-text">No activity yet.</div>`;
    return;
  }

  list.innerHTML = state.history
    .map((h) => {
      const meta = h.dim !== 'overall' ? DIM_META[h.dim] : null;
      const badgeClass = meta ? meta.badgeClass : 'dim-overall';
      const badgeLabel = meta ? meta.label : 'Overall';
      return `
        <div class="activity-row">
          <div class="activity-left">
            <span class="dim-badge ${badgeClass}">${badgeLabel}</span>
            <span class="truncate" style="font-size:13px;">${esc(h.text)}</span>
          </div>
          <span class="helper-text tabular" style="flex-shrink:0;">${timeAgo(h.timestamp)}</span>
        </div>
      `;
    })
    .join('');
}

/* ============================================================
   PLAYER DETAIL MODAL
============================================================ */
function openPlayerModal(playerId: string): void {
  const stats = computeAllStats(state);
  const item = stats.overallMap[playerId];
  if (!item) return;
  const p = item.player;

  document.getElementById('player-modal-title')!.textContent = p.name;
  const body = document.getElementById('player-modal-body')!;

  const skillRows = DIM_ORDER.map((d) => {
    const meta = DIM_META[d];
    const st = item.dims[d];
    return `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:9px 0;">
        <div style="display:flex;align-items:center;gap:10px;">
          <span class="dim-badge ${meta.badgeClass}" style="min-width:78px;">${meta.label}</span>
          <span class="helper-text tabular">${st ? `#${st.rank} · ${TIERS[st.tier].label}` : 'Unranked'}</span>
        </div>
        <div class="score-ring score-ring-sm ${tierRingClass(st?.tier)}">${formatScore(st?.score)}</div>
      </div>
    `;
  }).join('');

  body.innerHTML = `
    <div class="stack-md">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
        <div class="player-ident">
          <div class="avatar" style="width:42px;height:42px;font-size:13.5px;">${esc(getInitials(p.name))}</div>
          <div class="player-name truncate" style="font-size:16px;">${esc(p.name)}</div>
        </div>
        <div class="score-ring ${tierRingClass(item.overallTier)}">${formatScore(item.overallScore)}</div>
      </div>

      <div class="skill-slot list-divide" style="padding:4px 14px;">
        ${skillRows}
      </div>

      ${
        !isReadOnly()
          ? `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <button id="btn-delete-player" type="button" class="btn btn-danger">Remove</button>
          <button id="btn-rerank-player" type="button" class="btn btn-primary">Rank / Edit Skills</button>
        </div>
      `
          : ''
      }
    </div>
  `;

  document.getElementById('modal-player')!.classList.remove('hidden');

  body.querySelector('#btn-rerank-player')?.addEventListener('click', () => {
    closePlayerModal();
    openRankModal(playerId);
  });

  body.querySelector('#btn-delete-player')?.addEventListener('click', () => {
    for (const d of DIM_ORDER) removePlayerFromDimension(state, playerId, d);
    delete state.players[playerId];
    ui.lineupSelectedIds = ui.lineupSelectedIds.filter((id) => id !== playerId);
    addHistory(state, `Removed ${p.name}`, 'overall', playerId);
    persistState();
    closePlayerModal();
    renderAll();
    showToast(`Removed ${p.name}`);
  });
}

function closePlayerModal(): void {
  document.getElementById('modal-player')!.classList.add('hidden');
}

/* ============================================================
   RENDER: LINEUPS (6 OR 7 PLAYER OPTIMIZER)
============================================================ */
function roleTagClass(role: LineupRole): string {
  if (role === 'Set') return 'role-set';
  if (role === 'OH1' || role === 'OH2') return 'role-oh';
  if (role === 'M1' || role === 'M2') return 'role-mid';
  if (role === 'Oppo') return 'role-oppo';
  return 'role-flex';
}

function roleLabel(role: LineupRole): string {
  if (role === 'OH1' || role === 'OH2') return 'Outside';
  if (role === 'M1' || role === 'M2') return 'Middle';
  return role;
}

function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] || fullName;
}

function renderCourtCell(slot: CourtSlot, zoneLabel: string, note = ''): string {
  return `
    <div class="court-cell">
      <span class="court-zone">${esc(zoneLabel)}</span>
      <span class="role-tag ${roleTagClass(slot.role)}">${esc(roleLabel(slot.role))}</span>
      <span class="court-player truncate" title="${esc(slot.player.name)}">${esc(firstName(slot.player.name))}</span>
      ${note ? `<span class="cell-note">${esc(note)}</span>` : ''}
    </div>
  `;
}

function renderRecommendationCard(
  title: string,
  badgeClass: string,
  badgeText: string,
  rec: LineupRecommendation,
  playerCount: 6 | 7,
): string {
  const n = rec.slots.length;
  const totalSubRots = n * 2;

  // Rotated order starting from Zone 1 (Server); for 7 players index 1 is Bench (subbing in next on serve)
  const rotatedOrder = Array.from({ length: n }, (_, i) => rec.slots[(rec.startOffset + i) % n]);
  const orderText = rotatedOrder
    .map((s, idx) => {
      const prefix = idx === 0 ? 'Serve: ' : n === 7 && idx === 1 ? 'Bench: ' : '';
      return `${prefix}${firstName(s.player.name)} (${roleLabel(s.role)})`;
    })
    .join(' → ');

  const weakCheckHtml =
    rec.receiveAdjWeakCount === 0
      ? `<span class="dim-badge tier-good-bg tier-good-text">Weak receivers separated</span>`
      : `<span class="dim-badge tier-okay-bg tier-okay-text">${rec.receiveAdjWeakCount} rot with adjacent weak receivers</span>`;

  // Group paired Receive + Serve sub-rotations into N visual formation cards
  const rotCardsHtml: string[] = [];
  for (let i = 0; i < rec.rotations.length; i += 2) {
    const recRot = rec.rotations[i];
    const srvRot = rec.rotations[i + 1];
    const setterId = recRot.activeSetter?.player.id ?? null;
    const pulledId = recRot.pulledBack?.player.id ?? null;
    const setterInBack = setterId !== null && recRot.backRow.some((s) => s.player.id === setterId);

    const cellNote = (slot: CourtSlot, isFront: boolean): string => {
      if (pulledId && slot.player.id === pulledId) return '↓ Rec';
      if (setterId && slot.player.id === setterId) {
        if (!isFront && setterInBack) return 'Hidden (Rec)';
        return 'Sets';
      }
      return '';
    };

    const recLineNames = recRot.receivers
      .map((s) => `${esc(firstName(s.player.name))}${pulledId === s.player.id ? '↓' : ''}`)
      .join(' · ');
    const srvLineNames = srvRot.receivers.map((s) => esc(firstName(s.player.name))).join(' · ');
    const setterLabel = recRot.activeSetter ? `× ${esc(firstName(recRot.activeSetter.player.name))}` : 'no setter';
    const adjFlag = recRot.hasAdjacentWeakReceivers ? ' ⚠' : '';

    rotCardsHtml.push(`
      <div class="rot-card">
        <div class="rot-card-head">
          <strong style="font-size:13px;">Rotation ${recRot.rotationNumber}</strong>
          <div class="rot-scores tabular">
            <span class="rot-phase rot-phase-rec">Rec ${recRot.passingScore.toFixed(1)}${adjFlag}</span>
            <span class="rot-phase rot-phase-srv">Srv ${srvRot.passingScore.toFixed(1)}</span>
            <span class="rot-phase rot-phase-hit">Hit ${recRot.hittingScore.toFixed(1)}</span>
          </div>
        </div>

        <div class="court-box court-mini">
          <div class="court-row">
            ${renderCourtCell(recRot.frontRow[0], 'FL · Z4', cellNote(recRot.frontRow[0], true))}
            ${renderCourtCell(recRot.frontRow[1], 'FM · Z3', cellNote(recRot.frontRow[1], true))}
            ${renderCourtCell(recRot.frontRow[2], 'FR · Z2', cellNote(recRot.frontRow[2], true))}
          </div>
          <div class="court-row">
            ${renderCourtCell(recRot.backRow[0], 'BL · Z5', cellNote(recRot.backRow[0], false))}
            ${renderCourtCell(recRot.backRow[1], 'BM · Z6', cellNote(recRot.backRow[1], false))}
            ${renderCourtCell(recRot.backRow[2], 'Serve · Z1', cellNote(recRot.backRow[2], false))}
          </div>
          ${
            recRot.bench
              ? `
            <div class="court-bench">
              <span class="helper-text">Bench (next serve)</span>
              <span style="display:inline-flex;align-items:center;gap:5px;font-weight:700;">
                <span class="role-tag ${roleTagClass(recRot.bench.role)}">${esc(roleLabel(recRot.bench.role))}</span>
                <span>${esc(firstName(recRot.bench.player.name))}</span>
              </span>
            </div>
          `
              : ''
          }
        </div>

        <div class="rot-meta-lines">
          <div><strong>Receive:</strong> ${recLineNames} · <strong>Serve:</strong> ${srvLineNames}</div>
          <div><strong>Hitters:</strong> ${recRot.attackers.map((s) => esc(firstName(s.player.name))).join(', ') || '—'} <span class="helper-text">${setterLabel}</span></div>
        </div>
      </div>
    `);
  }

  return `
    <div class="card card-pad-lg stack-md">
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;">
        <div style="display:flex;align-items:center;gap:8px;">
          <span class="dim-badge ${badgeClass}">${esc(badgeText)}</span>
          <h3 style="margin:0;font-size:15px;font-weight:800;">${esc(title)}</h3>
        </div>
        ${weakCheckHtml}
      </div>

      <div class="lineup-metrics">
        <div class="metric-box">
          <div class="metric-lbl">Avg Passing (${totalSubRots} rots)</div>
          <div class="metric-val tabular">${rec.avgPassing.toFixed(2)}</div>
        </div>
        <div class="metric-box">
          <div class="metric-lbl">Avg Hitting (${totalSubRots} rots)</div>
          <div class="metric-val tabular">${rec.avgHitting.toFixed(2)}</div>
        </div>
      </div>

      <div class="court-box">
        <div class="court-net">Net · Starting Formation (R1)</div>
        <div class="court-row">
          ${renderCourtCell(rec.startingFrontRow[0], 'FL · Z4')}
          ${renderCourtCell(rec.startingFrontRow[1], 'FM · Z3')}
          ${renderCourtCell(rec.startingFrontRow[2], 'FR · Z2')}
        </div>
        <div class="court-row">
          ${renderCourtCell(rec.startingBackRow[0], 'BL · Z5')}
          ${renderCourtCell(rec.startingBackRow[1], 'BM · Z6')}
          ${renderCourtCell(rec.startingBackRow[2], 'Server · Z1')}
        </div>
        ${
          rec.startingBench
            ? `
          <div class="court-bench">
            <span class="helper-text">Starting Bench (subs in on serve)</span>
            <span style="display:inline-flex;align-items:center;gap:6px;font-weight:700;">
              <span class="role-tag ${roleTagClass(rec.startingBench.role)}">${esc(roleLabel(rec.startingBench.role))}</span>
              <span>${esc(rec.startingBench.player.name)}</span>
            </span>
          </div>
        `
            : ''
        }
      </div>

      <div class="helper-text" style="line-height:1.5;">
        <strong style="color:var(--text);">Order (${playerCount}):</strong> ${esc(orderText)}
      </div>

      <details class="rot-details">
        <summary>View all ${n} rotations &amp; formations (weakest last)</summary>
        <div class="rot-cards-list">
          ${rotCardsHtml.join('')}
        </div>
      </details>
    </div>
  `;
}

function renderLineups(stats: AllStats): void {
  const pickerEl = document.getElementById('lineup-picker')!;
  const resultsEl = document.getElementById('lineup-results')!;
  const countEl = document.getElementById('lineup-selected-count')!;
  const clearBtn = document.getElementById('btn-clear-lineup') as HTMLButtonElement;

  // Prune any player IDs that no longer exist
  ui.lineupSelectedIds = ui.lineupSelectedIds.filter((id) => Boolean(state.players[id]));
  const selectedSet = new Set(ui.lineupSelectedIds);

  const allPlayers = stats.overallList;
  const selCount = ui.lineupSelectedIds.length;
  countEl.textContent = `${selCount} selected (pick 6 or 7)`;
  clearBtn.classList.toggle('hidden', selCount === 0);

  if (allPlayers.length < 6) {
    pickerEl.innerHTML = `
      <div class="empty-box" style="padding:20px 10px;">
        <div class="empty-title">Need at least 6 players</div>
        <p class="empty-sub">You currently have ${allPlayers.length} player${allPlayers.length === 1 ? '' : 's'}. Add at least 6 players to generate starting lineups.</p>
      </div>
    `;
    resultsEl.innerHTML = '';
    return;
  }

  pickerEl.innerHTML = `
    <div class="lineup-picker-grid">
      ${allPlayers
        .map((item) => {
          const p = item.player;
          const isSel = selectedSet.has(p.id);
          const hasSet = Boolean(item.dims.setting);
          const hasBlk = Boolean(item.dims.blocking);
          const passTxt = item.dims.passing ? formatScore(item.dims.passing.score) : '—';
          const hitTxt = item.dims.hitting ? formatScore(item.dims.hitting.score) : '—';
          const badges = [
            hasSet ? `<span style="color:var(--dim-setting);font-weight:700;">Set</span>` : '',
            hasBlk ? `<span style="color:var(--dim-blocking);font-weight:700;">Blk</span>` : '',
          ]
            .filter(Boolean)
            .join(' · ');

          return `
            <button type="button" data-toggle-lineup="${esc(p.id)}" class="picker-chip ${isSel ? 'selected' : ''}" aria-pressed="${isSel}">
              <span class="picker-check" aria-hidden="true">
                ${isSel ? `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>` : ''}
              </span>
              <div style="min-width:0;flex:1;">
                <div class="truncate" style="font-size:13px;font-weight:700;">${esc(p.name)}</div>
                <div class="picker-meta tabular">
                  <span>P ${passTxt}</span>
                  <span>·</span>
                  <span>H ${hitTxt}</span>
                  ${badges ? `<span>·</span>${badges}` : ''}
                </div>
              </div>
            </button>
          `;
        })
        .join('')}
    </div>
  `;

  pickerEl.querySelectorAll<HTMLButtonElement>('[data-toggle-lineup]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.toggleLineup!;
      if (selectedSet.has(id)) {
        ui.lineupSelectedIds = ui.lineupSelectedIds.filter((x) => x !== id);
      } else {
        if (ui.lineupSelectedIds.length >= 7) {
          showToast('Max 7 players selected — uncheck someone first');
          return;
        }
        ui.lineupSelectedIds.push(id);
      }
      renderLineups(computeAllStats(state));
    });
  });

  if (selCount < 6) {
    const need = 6 - selCount;
    resultsEl.innerHTML = `
      <div class="card empty-box helper-text">
        Select ${need} more player${need === 1 ? '' : 's'} (6 or 7 total) to compute the optimal Passing &amp; Hitting starting lineups.
      </div>
    `;
    return;
  }

  const analysis = computeOptimalLineups(state, ui.lineupSelectedIds);
  if (!analysis.ok) {
    resultsEl.innerHTML = `
      <div class="card card-pad-lg">
        <div style="font-weight:700;font-size:14px;color:var(--bad);margin-bottom:4px;">Cannot form a valid lineup</div>
        <div class="helper-text">${esc(analysis.reason)}</div>
      </div>
    `;
    return;
  }

  resultsEl.innerHTML = `
    <div class="lineup-results-grid">
      ${renderRecommendationCard('Best Passing Lineup', 'dim-passing', 'Passing', analysis.bestPassing, analysis.playerCount)}
      ${renderRecommendationCard('Best Hitting Lineup', 'dim-hitting', 'Hitting', analysis.bestHitting, analysis.playerCount)}
    </div>
  `;
}

/* ============================================================
   GOOGLE SHEET & DATA MODAL
============================================================ */
function openStorageModal(): void {
  renderStorageModal();
  document.getElementById('modal-storage')!.classList.remove('hidden');
}

function closeStorageModal(): void {
  document.getElementById('modal-storage')!.classList.add('hidden');
}

function renderStorageModal(): void {
  const body = document.getElementById('storage-modal-body');
  if (!body) return;

  const cfg = getGoogleConfig();
  const hasCreds = Boolean(cfg.clientId && cfg.apiKey);
  const signedIn = Boolean(cloud.accessToken && Date.now() < cloud.tokenExpiresAt);

  let cloudSectionHtml = '';

  const persistenceLabel = cfg.authWorkerUrl
    ? cloud.workerSession
      ? 'Persistent sign-in active (Worker)'
      : 'Persistent sign-in enabled (Worker)'
    : 'Browser session (~1 hr across refreshes)';

  if (cloud.sheet) {
    const sheetUrl = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(cloud.sheet.id)}/edit`;
    const shareVeliUrl = `${window.location.origin}${window.location.pathname}?sheet=${encodeURIComponent(cloud.sheet.id)}`;
    cloudSectionHtml = `
      <div class="skill-slot stack-sm">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <div style="min-width:0;">
            <div style="font-weight:800;font-size:14px;" class="truncate">${esc(cloud.sheet.name)}</div>
            <div class="helper-text">${cloud.sheet.canEdit ? 'Editor access · Auto-syncing' : 'Viewer access · Read-only'}</div>
            <div class="helper-text">${esc(persistenceLabel)}</div>
          </div>
          <span class="dim-badge ${cloud.sheet.canEdit ? 'tier-good-bg tier-good-text' : 'dim-passing'}">
            ${cloud.sheet.canEdit ? 'Synced' : 'View Only'}
          </span>
        </div>

        <div style="display:flex;flex-wrap:wrap;gap:6px;">
          <a href="${sheetUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-sm" style="text-decoration:none;">
            Open in Sheets (Share)
          </a>
          <button id="btn-copy-veli-link" type="button" class="btn btn-sm" data-link="${esc(shareVeliUrl)}">Copy Veli Link</button>
          <button id="btn-refresh-sheet" type="button" class="btn btn-sm">Refresh</button>
          <button id="btn-switch-sheet" type="button" class="btn btn-sm">Switch Sheet</button>
        </div>

        ${
          cloud.status === 'expired'
            ? `<button id="btn-reconnect-sheet" type="button" class="btn btn-primary btn-sm">Reconnect Google Session</button>`
            : ''
        }

        <div style="padding-top:6px;border-top:1px solid var(--border);display:flex;justify-content:flex-end;">
          <button id="btn-disconnect-sheet" type="button" class="btn btn-ghost btn-sm">Disconnect</button>
        </div>
      </div>
    `;
  } else if (hasCreds && signedIn) {
    const localCount = Object.keys(state.players).length;
    cloudSectionHtml = `
      <div class="skill-slot stack-sm">
        <div style="font-weight:700;font-size:13.5px;">Signed in with Google</div>
        <p class="helper-text" style="margin:0;">
          ${esc(persistenceLabel)}. Create a new private Google Sheet in your Drive, or pick an existing / shared Sheet.
        </p>

        <div>
          <label for="new-sheet-title" class="field-label">New Sheet Name</label>
          <input id="new-sheet-title" type="text" class="input" value="Veli Volleyball Rankings" />
        </div>

        <button id="btn-create-sheet" type="button" class="btn btn-primary">
          Create New Veli Sheet${localCount > 0 ? ` (copy ${localCount} local players)` : ''}
        </button>

        <button id="btn-pick-sheet" type="button" class="btn">
          Open Sheet from Google Drive
        </button>
      </div>
    `;
  } else if (hasCreds) {
    cloudSectionHtml = `
      <div class="skill-slot stack-sm">
        <div style="font-weight:700;font-size:13.5px;">Sync with your Google Sheet</div>
        <p class="helper-text" style="margin:0;">
          Sign in with Google to store your rankings in a private Google Sheet you own. Manage sharing anytime using Google Sheets' Share button.
        </p>
        <button id="btn-google-signin" type="button" class="btn btn-primary">Sign in with Google</button>
      </div>
    `;
  } else {
    cloudSectionHtml = `
      <div class="skill-slot stack-sm">
        <div style="font-weight:700;font-size:13.5px;">One-Time Google Setup</div>
        <p class="helper-text" style="margin:0;">
          Add your Google OAuth Client ID and Picker API Key (either as GitHub Actions variables or below for this browser) to enable Google Sheet sync.
        </p>
      </div>
    `;
  }

  const credsSectionHtml = !cfg.fromEnv
    ? `
      <details ${!hasCreds ? 'open' : ''} class="skill-slot">
        <summary style="font-size:12.5px;font-weight:700;cursor:pointer;">Google API &amp; Worker Settings (this browser)</summary>
        <form id="form-google-creds" class="stack-sm" style="margin-top:10px;">
          <div>
            <label for="inp-client-id" class="field-label">OAuth Client ID</label>
            <input id="inp-client-id" type="text" class="input" value="${esc(cfg.clientId)}" placeholder="1234567890-xxxx.apps.googleusercontent.com" />
          </div>
          <div>
            <label for="inp-api-key" class="field-label">Google Picker API Key</label>
            <input id="inp-api-key" type="text" class="input" value="${esc(cfg.apiKey)}" placeholder="AIzaSy..." />
          </div>
          <div>
            <label for="inp-worker-url" class="field-label">Auth Worker URL (optional, for persistent sign-in)</label>
            <input id="inp-worker-url" type="url" class="input" value="${esc(cfg.authWorkerUrl)}" placeholder="https://veli-auth.your-subdomain.workers.dev" />
          </div>
          <div style="display:flex;gap:8px;justify-content:flex-end;">
            ${hasCreds || cfg.authWorkerUrl ? `<button id="btn-clear-creds" type="button" class="btn btn-ghost btn-sm">Clear</button>` : ''}
            <button type="submit" class="btn btn-primary btn-sm">Save Settings</button>
          </div>
        </form>
      </details>
    `
    : '';

  body.innerHTML = `
    <div class="stack-md">
      ${cloudSectionHtml}
      ${credsSectionHtml}

      <div style="padding-top:12px;border-top:1px solid var(--border-subtle);" class="stack-sm">
        <div style="font-size:12px;font-weight:700;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.04em;">Backup &amp; Board Tools</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
          <button id="btn-export-json" type="button" class="btn">Export JSON</button>
          <label class="btn" style="cursor:pointer;">
            Import JSON
            <input id="input-import-json" type="file" accept="application/json" class="hidden" />
          </label>
        </div>
        ${
          !isReadOnly()
            ? `
          <button id="btn-load-sample" type="button" class="btn">Load Sample Roster (8 players)</button>
          <button id="btn-clear-all" type="button" class="btn btn-danger">Clear All Players</button>
        `
            : ''
        }
      </div>
    </div>
  `;

  // Bind cloud actions
  body.querySelector('#btn-google-signin')?.addEventListener('click', () => void handleSignInAndAutoConnect());
  body.querySelector('#btn-reconnect-sheet')?.addEventListener('click', () => void handleSignInAndAutoConnect());
  body.querySelector('#btn-create-sheet')?.addEventListener('click', () => void handleCreateNewSheet());
  body.querySelector('#btn-pick-sheet')?.addEventListener('click', () => void handlePickExistingSheet());
  body.querySelector('#btn-switch-sheet')?.addEventListener('click', () => void handlePickExistingSheet());
  body.querySelector('#btn-refresh-sheet')?.addEventListener('click', () => void handleRefreshFromSheet());
  body.querySelector('#btn-disconnect-sheet')?.addEventListener('click', handleDisconnectSheet);

  body.querySelector<HTMLButtonElement>('#btn-copy-veli-link')?.addEventListener('click', async (e) => {
    const link = (e.currentTarget as HTMLButtonElement).dataset.link || '';
    try {
      await navigator.clipboard.writeText(link);
      showToast('Copied Veli link — share the Sheet in Google Sheets first');
    } catch {
      showToast(link);
    }
  });

  // Bind local credential override form
  body.querySelector('#form-google-creds')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const cid = (body.querySelector('#inp-client-id') as HTMLInputElement).value.trim();
    const key = (body.querySelector('#inp-api-key') as HTMLInputElement).value.trim();
    const wurl = (body.querySelector('#inp-worker-url') as HTMLInputElement).value.trim();
    saveGoogleConfigOverride(cid, key, wurl);
    renderStorageModal();
    renderSyncBar();
    showToast('Saved settings for this browser');
  });

  body.querySelector('#btn-clear-creds')?.addEventListener('click', () => {
    clearGoogleConfigOverride();
    renderStorageModal();
    renderSyncBar();
    showToast('Cleared browser Google settings');
  });

  // Bind backup tools
  body.querySelector('#btn-export-json')?.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `veli-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Exported JSON');
  });

  body.querySelector<HTMLInputElement>('#input-import-json')?.addEventListener('change', (e) => {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!parsed || typeof parsed !== 'object' || !parsed.players || !parsed.rankings) {
          throw new Error('Invalid');
        }
        state = normalizeState(parsed);
        ui.currentDuel = null;
        persistState();
        closeStorageModal();
        renderAll();
        showToast(`Imported ${Object.keys(state.players).length} players`);
      } catch {
        showToast('Invalid Veli JSON file');
      }
      input.value = '';
    };
    reader.readAsText(file);
  });

  body.querySelector('#btn-load-sample')?.addEventListener('click', () => {
    state = createSampleState();
    ui.currentDuel = null;
    persistState();
    closeStorageModal();
    renderAll();
    showToast('Loaded 8 sample players');
  });

  body.querySelector('#btn-clear-all')?.addEventListener('click', () => {
    state = createEmptyState();
    ui.currentDuel = null;
    persistState();
    closeStorageModal();
    renderAll();
    showToast('Cleared all players');
  });
}

/* ============================================================
   GLOBAL EVENT WIRING
============================================================ */
function wireGlobalEvents(): void {
  // Primary tabs
  document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((tab) => {
    tab.addEventListener('click', () => {
      ui.view = tab.dataset.view as 'rankings' | 'lineups' | 'duel' | 'activity';
      document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((t) => {
        t.setAttribute('aria-selected', t.dataset.view === ui.view ? 'true' : 'false');
      });
      (['rankings', 'lineups', 'duel', 'activity'] as const).forEach((v) => {
        document.getElementById('view-' + v)!.classList.toggle('hidden', v !== ui.view);
      });
      renderAll();
    });
  });

  // Dimension pills
  document.querySelectorAll<HTMLButtonElement>('.dim-switch').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.dimension = btn.dataset.dim as 'overall' | DimensionKey;
      renderAll();
    });
  });

  // Search & tier filter
  document.getElementById('search-input')!.addEventListener('input', (e) => {
    ui.search = (e.currentTarget as HTMLInputElement).value;
    renderRankings(computeAllStats(state));
  });
  document.getElementById('filter-tier')!.addEventListener('change', (e) => {
    ui.tier = (e.currentTarget as HTMLSelectElement).value as 'ALL' | TierKey;
    renderRankings(computeAllStats(state));
  });

  // Lineup clear button
  document.getElementById('btn-clear-lineup')!.addEventListener('click', () => {
    ui.lineupSelectedIds = [];
    renderLineups(computeAllStats(state));
  });

  // Duel dimension pills
  document.querySelectorAll<HTMLButtonElement>('.duel-dim-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.duelDim = btn.dataset.duelDim as 'mixed' | DimensionKey;
      ui.currentDuel = null;
      renderDuel(computeAllStats(state));
    });
  });

  // Header buttons
  document.getElementById('btn-theme')!.addEventListener('click', toggleTheme);
  document.getElementById('btn-storage')!.addEventListener('click', openStorageModal);
  document.getElementById('btn-add-player')!.addEventListener('click', () => openRankModal(null));

  // Modal close / save buttons
  document.getElementById('btn-close-rank-modal')!.addEventListener('click', closeRankModal);
  document.getElementById('btn-cancel-rank')!.addEventListener('click', closeRankModal);
  document.getElementById('btn-save-rank')!.addEventListener('click', commitRankSession);
  document.getElementById('btn-close-player-modal')!.addEventListener('click', closePlayerModal);
  document.getElementById('btn-close-storage-modal')!.addEventListener('click', closeStorageModal);

  document.getElementById('rank-inp-name')!.addEventListener('input', (e) => {
    if (!rankSession) return;
    rankSession.name = (e.currentTarget as HTMLInputElement).value;
    updateLivePlayerLabels();
  });

  // Backdrop click-to-close
  (
    [
      ['modal-rank', closeRankModal],
      ['modal-player', closePlayerModal],
      ['modal-storage', closeStorageModal],
    ] as const
  ).forEach(([id, closeFn]) => {
    document.getElementById(id)!.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).id === id) closeFn();
    });
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    const tag = ((e.target as HTMLElement)?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      if (e.key === 'Escape') (e.target as HTMLElement).blur();
      return;
    }
    if (e.key === 'Escape') {
      if (rankSession) closeRankModal();
      else if (!document.getElementById('modal-player')!.classList.contains('hidden')) closePlayerModal();
      else if (!document.getElementById('modal-storage')!.classList.contains('hidden')) closeStorageModal();
      return;
    }
    if (
      ui.view === 'duel' &&
      ui.currentDuel &&
      !isReadOnly() &&
      !rankSession &&
      document.getElementById('modal-player')!.classList.contains('hidden') &&
      document.getElementById('modal-storage')!.classList.contains('hidden')
    ) {
      const { dim, leftId, rightId } = ui.currentDuel;
      if (e.key === 'ArrowLeft' || e.key === '1') {
        e.preventDefault();
        resolveDuel(leftId, rightId, dim);
      } else if (e.key === 'ArrowRight' || e.key === '2') {
        e.preventDefault();
        resolveDuel(rightId, leftId, dim);
      }
    }
  });

  // Cross-tab instant sync (same browser)
  window.addEventListener('storage', handleStorageSyncEvent);

  // Auto-refresh from Google Sheet when returning to this tab/window
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void checkForRemoteUpdates();
    }
  });
  window.addEventListener('focus', () => {
    void checkForRemoteUpdates();
  });
}

/* ============================================================
   BOOT (RESTORE SESSION & AUTO-CONNECT SHEET)
============================================================ */
async function bootstrapAuthAndSheet(): Promise<void> {
  const cfg = getGoogleConfig();

  // 1. Handle redirect callback from Cloudflare Worker (#veli_auth=... or #veli_auth_error=...)
  const hashResult = consumeWorkerAuthHash();
  if (hashResult) {
    if (hashResult.error) {
      showToast(`Google sign-in error: ${hashResult.error}`);
    } else if (hashResult.auth) {
      applyAuthSession(hashResult.auth);
      const targetId = cloud.pendingUrlSheetId || getSavedSheetMeta()?.id || null;
      if (targetId) {
        await connectSheetById(targetId, true);
      } else {
        renderAll();
        openStorageModal();
        showToast('Signed in with Google — create or pick a Sheet');
      }
      return;
    }
  }

  // 2. Restore saved session from localStorage (survives refreshes & tab closes)
  const saved = getSavedAuthSession();
  if (saved) {
    if (saved.accessToken && Date.now() < saved.expiresAt) {
      cloud.accessToken = saved.accessToken;
      cloud.tokenExpiresAt = saved.expiresAt;
      cloud.workerSession = saved.session;
    } else if (saved.session && cfg.authWorkerUrl) {
      // Silently refresh expired 1-hour access token via Cloudflare Worker
      cloud.workerSession = saved.session;
      cloud.status = 'connecting';
      renderSyncBar();
      try {
        const refreshed = await refreshViaWorker(cfg.authWorkerUrl, saved.session);
        applyAuthSession(refreshed);
      } catch {
        clearSavedAuthSession();
        cloud.workerSession = '';
        cloud.status = 'local';
        renderSyncBar();
      }
    } else {
      clearSavedAuthSession();
    }
  }

  // 3. If we have a live token + a remembered/URL sheet, auto-connect with zero clicks
  if (cloud.accessToken && Date.now() < cloud.tokenExpiresAt) {
    const targetId = cloud.pendingUrlSheetId || getSavedSheetMeta()?.id || null;
    if (targetId) {
      await connectSheetById(targetId, true);
      return;
    }
  }

  renderAll();
}

initTheme();
mountApp();

// Detect ?sheet=<id> query param for shared/bookmarked sheet links
const urlParams = new URLSearchParams(window.location.search);
const urlSheetId = urlParams.get('sheet');
if (urlSheetId && urlSheetId.trim()) {
  cloud.pendingUrlSheetId = urlSheetId.trim();
}

renderAll();
void bootstrapAuthAndSheet();
