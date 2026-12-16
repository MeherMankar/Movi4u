# 🎬 Movi4u

A Telegram bot + streaming web app that lets users watch movies and series free, inside Telegram — no ads, no redirects.

## Architecture

```
pnpm monorepo
├── artifacts/
│   ├── api-server/     Express API + static file server (built with esbuild)
│   ├── movi4u-app/      React + Vite player web app (served by api-server in prod)
│   └── tg-bot/         Telegram bot (grammY)
└── Dockerfile          Multi-stage build → single deployable image
```

In production the **api-server** serves the React frontend as static files and runs alongside the **Telegram bot** (started by `start.sh`).

---

## Environment Variables

| Variable | Required | Description |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | ✅ Required | Get from [@BotFather](https://t.me/BotFather) on Telegram |
| `OWNER_ID` | Required for imports | Numeric Telegram user ID allowed to use owner-only bot commands |
| `TMDB_API_KEY` | ⚠️ Optional | [themoviedb.org](https://www.themoviedb.org/settings/api) free account. Enables web catalog browsing and bot Trending, Popular, and Genre browse. |
| `PLAYER_URL` | ✅ Required | Full URL of your deployed service (e.g. `https://your-app.onrender.com/movi4u-app/`). The bot uses this to build the Watch links it sends to users. |
| `PORT` | Optional | HTTP port for the API server. Defaults to `8080`. Render sets this automatically to `10000`. |
| `NODE_ENV` | Optional | Set to `production` in Docker/Render (already in Dockerfile). |
| `TELEGRAM_API_ID` | Optional | Telegram API ID from [my.telegram.org](https://my.telegram.org) for userbot imports |
| `TELEGRAM_API_HASH` | Optional | Telegram API hash for userbot imports |
| `TELEGRAM_USERBOT_SESSION` | Optional | Optional session-string override; normally, sign in with `/login` and the bot stores the session under `MOVIE_STORAGE_DIR` |
| `MOVIE_STORAGE_DIR` | Optional | Directory for imported video files; defaults to `data/movies` in the repository root |
| `MAX_IMPORTED_VIDEO_BYTES` | Optional | Maximum video size accepted by `/import`; defaults to 4 GiB |

### Import videos from private Telegram channels

The optional userbot feature copies one video post at a time from a private channel that the logged-in Telegram account can already access. It does not join channels or bypass channel restrictions. Only the configured `OWNER_ID` can run `/import`, and only in a private chat with the bot. Import only videos you have the right to store and make available.

1. Set `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` from [my.telegram.org](https://my.telegram.org).
2. Configure `OWNER_ID`, `PLAYER_URL`, and a persistent `MOVIE_STORAGE_DIR` on the deployment.
3. In a private chat with the bot, send `/login`. Reply with your phone number, Telegram login code, and 2-step verification password if requested. Telegram chooses where the code is delivered (often the Telegram service chat on an already signed-in device); the code does not come from this bot. If you cannot access the code, use `/login qr` and scan the QR with Telegram on a device already signed in to that account (`Settings` → `Devices` → `Link Desktop Device`). The QR refreshes automatically and should not be shared. `/login sms` requests SMS/call fallback, which Telegram may not offer for the number. The bot deletes each text reply after receiving it and saves the session to `MOVIE_STORAGE_DIR/telegram-userbot.session`. Use `/logout` to disconnect and remove the saved session. Avoid setting `TELEGRAM_USERBOT_SESSION` unless you specifically want to provide a pre-generated session instead.
4. Send `/import https://t.me/c/<channel>/<message> | Movie title`. The account must already be a member of the channel. The supported link format is a private channel post link (`t.me/c/...`); imported videos support MP4, WebM, MOV, MKV, AVI, M4V, and 3GP files.

The bot downloads a separate copy onto the server. Its returned watch URL is a bearer link: anyone who has it can play that imported file. Browser codec support varies by container and device. Use persistent disk storage for deployments that restart or redeploy; imported videos stored on an ephemeral filesystem are lost when that filesystem is replaced. Set `MAX_IMPORTED_VIDEO_BYTES` to a positive byte count to change the default size limit.

### What works without TMDB_API_KEY

- ✅ `/movie <title>` — search via free IMDB API
- ✅ `/series <title>` — search via free IMDB API
- ✅ `/search <title>` — search via free IMDB API
- ✅ Plain text search in chat
- ✅ Movie/series detail cards (via free Cinemeta/Stremio API)
- ✅ Personal library and playback history
- ❌ Web catalog search, filters, and genre lists — need TMDB key
- ❌ `/trending` — needs TMDB key
- ❌ `/popular` — needs TMDB key
- ❌ `/popular_series` — needs TMDB key
- ❌ `/genres` — needs TMDB key

---

## Deploy to Render

1. Push this repo to GitHub
2. Go to [render.com](https://render.com) → New → Blueprint
3. Connect your GitHub repo — Render will read `render.yaml` automatically
4. Set the secret environment variables when prompted:
   - `TELEGRAM_BOT_TOKEN`
   - `TMDB_API_KEY` (optional)
   - `PLAYER_URL` → set this **after** your first deploy once you know the Render URL

> **Tip:** After first deploy, copy the `https://your-app.onrender.com` URL, set it as `PLAYER_URL` (add `/movi4u-app/` at the end), then redeploy.

---

## Deploy with Docker (any server)

```bash
# Build
docker build -t movi4u .

# Run
docker run -d \
  -p 8080:8080 \
  -e TELEGRAM_BOT_TOKEN=your_token_here \
  -e TMDB_API_KEY=your_key_here \
  -e PLAYER_URL=https://your-domain.com/movi4u-app/ \
  --name movi4u \
  movi4u
```

Health check: `GET /api/health`

---

## Local Development (Replit or any machine with pnpm)

```bash
pnpm install

# Copy and fill in your secrets
cp .env.example .env

# Start all services in separate terminals:
pnpm --filter @workspace/api-server run dev       # API server → :8080
pnpm --filter @workspace/movi4u-app run dev        # Vite dev server → :23175
pnpm --filter @workspace/tg-bot run start         # Telegram bot
```

The Vite dev server proxies `/api` to `http://127.0.0.1:8080`; set `API_PROXY_TARGET` if your API server uses another address.

## Web Catalog

The web app opens to a metadata catalog with movie/series tabs, title search, trending/popular/latest views, language and genre filters, and pagination. Catalog cards link to TMDB for title details; they are not stream links. Configure `TMDB_API_KEY` on the API server to enable catalog requests. The catalog API keeps the key server-side.

The **Local file** control plays a video selected from your device with browser-native controls. The file is never uploaded.

## Personal Library

The app includes a personal library with **Continue watching**, **Watchlist**, and **Liked** shelves. Search saved titles by name, year, or description, and select multiple entries to remove them from the current shelf. Open `/?library=1` on the player site to view it; use the player screen buttons to save or like a title. Library data is stored in that browser's local storage and is not synced between devices or Telegram accounts.

Continue watching remembers the last opened title and, for series, the selected season and episode. Exact playback timestamps are not available for the cross-origin iframe player. In Telegram, `/library` opens the library as a Mini App and `/web` opens the catalog in a browser.

---

## Tech Stack

| Layer | Tech |
|---|---|
| Bot framework | [grammY](https://grammy.dev) + @grammyjs/runner (concurrent) |
| Movie search | [IMDB suggestion API](https://v2.sg.media-imdb.com/suggests/) (free, no key) |
| Movie metadata | [Cinemeta / Stremio](https://cinemeta.strem.io) (free, no key) |
| Trending/Browse | [TMDB API](https://www.themoviedb.org/) (free key) |
| Frontend | React 18 + Vite + Vidstack player |
| API server | Express 5 + esbuild bundle |
| Container | Docker multi-stage (Node 20 slim) |
