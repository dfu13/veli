/**
 * Veli OAuth Refresh Worker (Cloudflare Workers — zero dependencies)
 *
 * Exchanges Google OAuth authorization codes for offline refresh tokens,
 * encrypts refresh tokens with AES-256-GCM (never exposed in plaintext),
 * and silently mints fresh 1-hour access tokens for Veli on demand.
 *
 * Required Cloudflare Worker Secrets:
 *   GOOGLE_CLIENT_ID     - Web OAuth Client ID from Google Cloud Console
 *   GOOGLE_CLIENT_SECRET - Web OAuth Client Secret from Google Cloud Console
 *   SESSION_SECRET       - Any long random string (e.g. 32+ chars) for AES-GCM encryption
 *
 * Optional Variable (pre-set in wrangler.toml):
 *   ALLOWED_ORIGINS      - Comma-separated allowed origins (default: https://veli.davidrayfu.com,http://localhost:5173)
 */

interface Env {
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  SESSION_SECRET: string;
  ALLOWED_ORIGINS?: string;
}

const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function getAllowedOrigins(env: Env): string[] {
  const raw = env.ALLOWED_ORIGINS || 'https://*.davidrayfu.com,https://davidrayfu.com,http://localhost:5173';
  return raw
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

function isOriginAllowed(origin: string, allowedPatterns: string[]): boolean {
  const normalized = origin.replace(/\/+$/, '');
  if (!normalized) return false;
  for (const pattern of allowedPatterns) {
    if (pattern === normalized) return true;
    const wildcardMatch = pattern.match(/^(https?:\/\/)\*\.(.+)$/);
    if (wildcardMatch) {
      const [, scheme, baseDomain] = wildcardMatch;
      if (normalized.startsWith(scheme)) {
        const host = normalized.slice(scheme.length);
        const suffix = `.${baseDomain}`;
        if (host.endsWith(suffix)) {
          const sub = host.slice(0, -suffix.length);
          if (/^[a-z0-9-]+(\.[a-z0-9-]+)*$/i.test(sub)) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = (request.headers.get('Origin') || '').replace(/\/+$/, '');
  const allowed = getAllowedOrigins(env);
  const matched = isOriginAllowed(origin, allowed) ? origin : 'https://veli.davidrayfu.com';
  return {
    'Access-Control-Allow-Origin': matched,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin',
  };
}

function jsonResponse(body: unknown, status: number, request: Request, env: Env): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...corsHeaders(request, env),
    },
  });
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

async function deriveAesKey(secret: string): Promise<CryptoKey> {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(secret));
  return crypto.subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function encryptJson(payload: unknown, secret: string): Promise<string> {
  const key = await deriveAesKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = encoder.encode(JSON.stringify(payload));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));
  const combined = new Uint8Array(iv.length + cipher.length);
  combined.set(iv, 0);
  combined.set(cipher, iv.length);
  return toBase64Url(combined);
}

async function decryptJson<T>(token: string, secret: string): Promise<T> {
  const key = await deriveAesKey(secret);
  const combined = fromBase64Url(token);
  if (combined.length < 13) throw new Error('Invalid token');
  const iv = combined.slice(0, 12);
  const cipher = combined.slice(12);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, cipher);
  return JSON.parse(decoder.decode(plain)) as T;
}

function assertEnv(env: Env): string | null {
  if (!env.GOOGLE_CLIENT_ID) return 'Missing GOOGLE_CLIENT_ID secret';
  if (!env.GOOGLE_CLIENT_SECRET) return 'Missing GOOGLE_CLIENT_SECRET secret';
  if (!env.SESSION_SECRET) return 'Missing SESSION_SECRET secret';
  return null;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    // Health check
    if (url.pathname === '/' || url.pathname === '/health') {
      const missing = assertEnv(env);
      return jsonResponse({ ok: !missing, service: 'veli-auth', configError: missing || undefined }, 200, request, env);
    }

    const missing = assertEnv(env);
    if (missing) {
      return jsonResponse({ error: missing }, 500, request, env);
    }

    // 1. GET /auth/login?origin=https://veli.davidrayfu.com&returnPath=/
    if (url.pathname === '/auth/login' && request.method === 'GET') {
      const allowed = getAllowedOrigins(env);
      const reqOrigin = (url.searchParams.get('origin') || 'https://veli.davidrayfu.com').replace(/\/+$/, '');
      if (!isOriginAllowed(reqOrigin, allowed)) {
        return jsonResponse({ error: 'Origin not allowed' }, 403, request, env);
      }

      const rawReturnPath = url.searchParams.get('returnPath') || '/';
      const returnPath = rawReturnPath.startsWith('/') ? rawReturnPath : '/';

      const state = await encryptJson(
        { origin: reqOrigin, returnPath, exp: Date.now() + STATE_TTL_MS },
        env.SESSION_SECRET,
      );

      const redirectUri = `${url.origin}/auth/callback`;
      const googleAuthUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      googleAuthUrl.searchParams.set('client_id', env.GOOGLE_CLIENT_ID);
      googleAuthUrl.searchParams.set('redirect_uri', redirectUri);
      googleAuthUrl.searchParams.set('response_type', 'code');
      googleAuthUrl.searchParams.set('scope', DRIVE_FILE_SCOPE);
      googleAuthUrl.searchParams.set('access_type', 'offline');
      googleAuthUrl.searchParams.set('prompt', 'consent');
      googleAuthUrl.searchParams.set('include_granted_scopes', 'true');
      googleAuthUrl.searchParams.set('state', state);

      return Response.redirect(googleAuthUrl.toString(), 302);
    }

    // 2. GET /auth/callback?code=...&state=...
    if (url.pathname === '/auth/callback' && request.method === 'GET') {
      const stateParam = url.searchParams.get('state') || '';
      const errorParam = url.searchParams.get('error');
      const code = url.searchParams.get('code') || '';

      let stateData: { origin: string; returnPath: string; exp: number };
      try {
        stateData = await decryptJson(stateParam, env.SESSION_SECRET);
        if (!stateData.origin || Date.now() > stateData.exp) {
          throw new Error('Expired state');
        }
      } catch {
        return new Response('Invalid or expired login session. Please return to Veli and try again.', {
          status: 400,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }

      const targetBase = `${stateData.origin}${stateData.returnPath}`;

      if (errorParam || !code) {
        return Response.redirect(`${targetBase}#veli_auth_error=${encodeURIComponent(errorParam || 'missing_code')}`, 302);
      }

      const redirectUri = `${url.origin}/auth/callback`;
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: env.GOOGLE_CLIENT_ID,
          client_secret: env.GOOGLE_CLIENT_SECRET,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }),
      });

      const tokenJson = (await tokenRes.json()) as {
        access_token?: string;
        expires_in?: number;
        refresh_token?: string;
        error?: string;
        error_description?: string;
      };

      if (!tokenRes.ok || !tokenJson.access_token) {
        const msg = tokenJson.error_description || tokenJson.error || 'token_exchange_failed';
        return Response.redirect(`${targetBase}#veli_auth_error=${encodeURIComponent(msg)}`, 302);
      }

      const ttlSec = typeof tokenJson.expires_in === 'number' ? tokenJson.expires_in : 3600;
      const expiresAt = Date.now() + Math.max(60, ttlSec - 120) * 1000;
      const encryptedSession = tokenJson.refresh_token
        ? await encryptJson({ rt: tokenJson.refresh_token }, env.SESSION_SECRET)
        : '';

      const payload = toBase64Url(
        encoder.encode(
          JSON.stringify({
            accessToken: tokenJson.access_token,
            expiresAt,
            session: encryptedSession,
          }),
        ),
      );

      return Response.redirect(`${targetBase}#veli_auth=${payload}`, 302);
    }

    // 3. POST /auth/refresh { session }
    if (url.pathname === '/auth/refresh' && request.method === 'POST') {
      const origin = (request.headers.get('Origin') || '').replace(/\/+$/, '');
      if (origin && !isOriginAllowed(origin, getAllowedOrigins(env))) {
        return jsonResponse({ error: 'Origin not allowed' }, 403, request, env);
      }

      let body: { session?: string };
      try {
        body = (await request.json()) as { session?: string };
      } catch {
        return jsonResponse({ error: 'Invalid JSON body' }, 400, request, env);
      }

      if (!body.session) {
        return jsonResponse({ error: 'Missing session token' }, 400, request, env);
      }

      let decrypted: { rt?: string };
      try {
        decrypted = await decryptJson(body.session, env.SESSION_SECRET);
        if (!decrypted.rt) throw new Error('Missing refresh token');
      } catch {
        return jsonResponse({ error: 'invalid_session' }, 401, request, env);
      }

      const refreshRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          refresh_token: decrypted.rt,
          client_id: env.GOOGLE_CLIENT_ID,
          client_secret: env.GOOGLE_CLIENT_SECRET,
          grant_type: 'refresh_token',
        }),
      });

      const refreshJson = (await refreshRes.json()) as {
        access_token?: string;
        expires_in?: number;
        refresh_token?: string;
        error?: string;
        error_description?: string;
      };

      if (!refreshRes.ok || !refreshJson.access_token) {
        return jsonResponse(
          { error: 'refresh_expired', detail: refreshJson.error_description || refreshJson.error || 'Refresh failed' },
          401,
          request,
          env,
        );
      }

      const ttlSec = typeof refreshJson.expires_in === 'number' ? refreshJson.expires_in : 3600;
      const expiresAt = Date.now() + Math.max(60, ttlSec - 120) * 1000;
      const nextSession = refreshJson.refresh_token
        ? await encryptJson({ rt: refreshJson.refresh_token }, env.SESSION_SECRET)
        : body.session;

      return jsonResponse(
        {
          accessToken: refreshJson.access_token,
          expiresAt,
          session: nextSession,
        },
        200,
        request,
        env,
      );
    }

    // 4. POST /auth/logout { session }
    if (url.pathname === '/auth/logout' && request.method === 'POST') {
      try {
        const body = (await request.json()) as { session?: string };
        if (body.session) {
          const decrypted = await decryptJson<{ rt?: string }>(body.session, env.SESSION_SECRET);
          if (decrypted.rt) {
            await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(decrypted.rt)}`, {
              method: 'POST',
            });
          }
        }
      } catch {
        // best-effort revoke
      }
      return jsonResponse({ ok: true }, 200, request, env);
    }

    return jsonResponse({ error: 'Not found' }, 404, request, env);
  },
};
