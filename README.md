# Veli

Beli-style volleyball player rankings across **Passing, Hitting, Serving, Blocking, and Setting** — hosted statically on GitHub Pages (`veli.davidrayfu.com`) and stored privately in your own Google Sheet.

## Features
- **Five skills in order**: Passing, Hitting, Serving, Blocking, Setting.
- **Simultaneous stacked ranking**: Pick **Bad**, **Okay**, or **Good** and run pairwise binary-search comparisons across all 5 skills at the same time.
- **Optimal Lineups (6 or 7 players)**: Suggests the highest Passing and highest Hitting starting lineups across all 12/14 serve & receive rotations, with visual court formations and lowest-scored rotations rotated to the end.
- **Private Google Sheets storage (`drive.file`)**: Create a Sheet in your Google Drive or open a shared Sheet via Google's File Picker. Control privacy & Viewer/Editor access using Google Sheets' built-in **Share** button.
- **Persistent sign-in**: Keeps your Google session across page refreshes (~1 hr automatically), or indefinitely via the included zero-dependency Cloudflare Worker (`worker/`).

## Local Development

```bash
npm install
npm run dev
```

## Optional: Persistent Sign-In via Cloudflare Worker ($0)

The `worker/` folder contains a zero-dependency Cloudflare Worker that exchanges Google OAuth codes for encrypted offline refresh tokens so Veli silently refreshes your session without popups.

1. In [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages → Create → Import a repository** → select `dfu13/veli`:
   - **Root directory**: `worker`
   - **Deploy command**: `npx wrangler deploy`
2. In your new Worker's **Settings → Variables and Secrets**, add 3 **Secrets**:
   - `GOOGLE_CLIENT_ID` — your Google Web OAuth Client ID
   - `GOOGLE_CLIENT_SECRET` — your Google Web OAuth Client Secret
   - `SESSION_SECRET` — any long random string (32+ chars)
3. In [Google Cloud Console → Clients](https://console.cloud.google.com/auth/clients), open your Web OAuth Client and add under **Authorized redirect URIs**:
   - `https://<your-worker>.workers.dev/auth/callback`
4. Add your Worker URL to GitHub Repo **Settings → Secrets and variables → Actions → Variables**:
   - `VITE_AUTH_WORKER_URL` = `https://<your-worker>.workers.dev`
   *(Or paste it directly inside Veli's **Google Sheet → Settings** modal to test immediately.)*
