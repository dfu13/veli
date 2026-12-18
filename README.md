# Veli

Beli-style volleyball player rankings across **Passing, Hitting, Serving, Blocking, and Setting** — hosted statically on GitHub Pages (`veli.davidrayfu.com`) and stored privately in your own Google Sheet.

## Features
- **Five skills in order**: Passing, Hitting, Serving, Blocking, Setting.
- **Simultaneous stacked ranking**: Pick **Bad**, **Okay**, or **Good** and run pairwise binary-search comparisons across all 5 skills at the same time.
- **Dynamic 0–10 scores**: Automatically computed from relative rank within each tier.
- **Private Google Sheets storage (`drive.file`)**: Create a Sheet in your Google Drive or open a shared Sheet via Google's File Picker. Control privacy & Viewer/Editor access using Google Sheets' built-in **Share** button.
- **Quick Duel & Activity log**: Refine close matchups with 1-click duels and view ranking history.

## Local Development

```bash
npm install
npm run dev
```

## One-Time Google Sheet Sync Setup ($0)

1. Go to [Google Cloud Console](https://console.cloud.google.com/) and create a new project (e.g. **Veli**).
2. Enable **Google Sheets API**, **Google Drive API**, and **Google Picker API** (*APIs & Services → Library*).
3. Configure **Google Auth Platform → Branding / Audience**:
   - User Type: **External** (stay in **Testing** mode — free, no verification required).
   - Add your Gmail address (and any friends you want to share with) under **Test users**.
4. Create an **OAuth 2.0 Client ID** (*Clients → Create Client → Web application*):
   - **Authorized JavaScript origins**:
     - `https://veli.davidrayfu.com`
     - `http://localhost:5173` (optional, for local testing)
   - Copy the **Client ID**.
5. Create a **Browser API Key** (*APIs & Services → Credentials → Create credentials → API key*) for the Google File Picker:
   - Restrict by **Websites**: `https://veli.davidrayfu.com/*`
   - Restrict by **API**: `Google Picker API`
   - Copy the **API Key**.
6. Add both values in your GitHub repo under **Settings → Secrets and variables → Actions → Variables**:
   - `VITE_GOOGLE_CLIENT_ID`
   - `VITE_GOOGLE_API_KEY`
   *(Or paste them directly inside Veli's **Google Sheet** modal to test immediately in your browser.)*
