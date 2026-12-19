import type { GoogleConfig, StoredAuthSession } from './types';

const OVERRIDE_KEY = 'veli_google_config_override_v1';
const LAST_SHEET_KEY = 'veli_last_sheet_v1';
const AUTH_SESSION_KEY = 'veli_auth_session_v1';

function normalizeUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

export function getGoogleConfig(): GoogleConfig {
  const envClientId = (import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim();
  const envApiKey = (import.meta.env.VITE_GOOGLE_API_KEY || '').trim();
  const envWorkerUrl = normalizeUrl(import.meta.env.VITE_AUTH_WORKER_URL || '');

  let override: Partial<GoogleConfig> = {};
  try {
    const raw = window.localStorage.getItem(OVERRIDE_KEY);
    if (raw) override = JSON.parse(raw) as Partial<GoogleConfig>;
  } catch {
    // ignore storage errors
  }

  return {
    clientId: (envClientId || override.clientId || '').trim(),
    apiKey: (envApiKey || override.apiKey || '').trim(),
    authWorkerUrl: normalizeUrl(envWorkerUrl || override.authWorkerUrl || ''),
    fromEnv: Boolean(envClientId && envApiKey && envWorkerUrl),
  };
}

export function saveGoogleConfigOverride(clientId: string, apiKey: string, authWorkerUrl = ''): void {
  try {
    window.localStorage.setItem(
      OVERRIDE_KEY,
      JSON.stringify({
        clientId: clientId.trim(),
        apiKey: apiKey.trim(),
        authWorkerUrl: normalizeUrl(authWorkerUrl),
      }),
    );
  } catch {
    // ignore
  }
}

export function clearGoogleConfigOverride(): void {
  try {
    window.localStorage.removeItem(OVERRIDE_KEY);
  } catch {
    // ignore
  }
}

export function getSavedAuthSession(): StoredAuthSession | null {
  try {
    const raw = window.localStorage.getItem(AUTH_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredAuthSession>;
    if (typeof parsed.accessToken === 'string' && typeof parsed.expiresAt === 'number') {
      return {
        accessToken: parsed.accessToken,
        expiresAt: parsed.expiresAt,
        session: typeof parsed.session === 'string' ? parsed.session : '',
      };
    }
  } catch {
    // ignore
  }
  return null;
}

export function saveAuthSession(auth: StoredAuthSession): void {
  try {
    window.localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify(auth));
  } catch {
    // ignore
  }
}

export function clearSavedAuthSession(): void {
  try {
    window.localStorage.removeItem(AUTH_SESSION_KEY);
  } catch {
    // ignore
  }
}

export function getSavedSheetMeta(): { id: string; name: string } | null {
  try {
    const raw = window.localStorage.getItem(LAST_SHEET_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { id?: string; name?: string };
    if (parsed.id) return { id: parsed.id, name: parsed.name || 'Veli Rankings' };
  } catch {
    // ignore
  }
  return null;
}

export function saveSheetMeta(id: string, name: string): void {
  try {
    window.localStorage.setItem(LAST_SHEET_KEY, JSON.stringify({ id, name }));
  } catch {
    // ignore
  }
}

export function clearSavedSheetMeta(): void {
  try {
    window.localStorage.removeItem(LAST_SHEET_KEY);
  } catch {
    // ignore
  }
}

/** Extract the numeric GCP project number prefix from a Web OAuth Client ID for Google Picker. */
export function extractAppId(clientId: string): string {
  const idx = clientId.indexOf('-');
  return idx > 0 ? clientId.slice(0, idx) : '';
}
