import type { GoogleConfig } from './types';

const OVERRIDE_KEY = 'veli_google_config_override_v1';
const LAST_SHEET_KEY = 'veli_last_sheet_v1';

export function getGoogleConfig(): GoogleConfig {
  const envClientId = (import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim();
  const envApiKey = (import.meta.env.VITE_GOOGLE_API_KEY || '').trim();

  if (envClientId && envApiKey) {
    return { clientId: envClientId, apiKey: envApiKey, fromEnv: true };
  }

  try {
    const raw = window.localStorage.getItem(OVERRIDE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<GoogleConfig>;
      return {
        clientId: (parsed.clientId || envClientId || '').trim(),
        apiKey: (parsed.apiKey || envApiKey || '').trim(),
        fromEnv: false,
      };
    }
  } catch {
    // ignore storage errors
  }

  return { clientId: envClientId, apiKey: envApiKey, fromEnv: false };
}

export function saveGoogleConfigOverride(clientId: string, apiKey: string): void {
  try {
    window.localStorage.setItem(
      OVERRIDE_KEY,
      JSON.stringify({ clientId: clientId.trim(), apiKey: apiKey.trim() }),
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
