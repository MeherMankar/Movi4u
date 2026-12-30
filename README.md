# Movi4u

Movi4u is a pnpm monorepo for discovering movies and series, using a web player inside a Telegram Mini App, and managing media through a Telegram bot. The production Docker container runs the web/API server and bot; the historical userbot indexer is optional.

## Features

- Browse and search movies and series
- Open the web catalog, player, and personal library from Telegram
- Import authorized videos from private Telegram channels with the optional userbot
- Automatically index new posts from approved channels where the bot is an administrator
- Optionally backfill channel history with an authorized Telegram userbot
- Filter indexed titles by quality, language, year, season, episode, and parsed tags
- Manage media sources and playback sessions through the API
- Keep watchlist, liked titles, and playback history in the browser

## Project layout

```text
artifacts/
  api-server/       Express API and production static-file server
  movi4u-app/       React and Vite web app
  tg-bot/           grammY bot and Telegram indexer
lib/
  api-client-react/ Generated React API client
  api-spec/         OpenAPI specification
  api-zod/          Generated Zod schemas
  db/               MongoDB database package
scripts/            Startup supervisor and workspace scripts
```

## Requirements

- Node.js 20 or newer
- pnpm 10 or newer
- MongoDB database
- Telegram bot token from [BotFather](https://t.me/BotFather)

## Configuration

Copy `.env.example` to `.env` for local development. Do not commit `.env` or paste secret values into issues or chat.

### Minimum setup

The `.env.example` now shows only the basics. For the app, provide a MongoDB URI and Telegram bot token; add a TMDB key to index channel videos into the catalog. Set `OWNER_ID` if you want owner-only bot commands. Production hosting also needs the web-app login and signing secrets shown in the production section of the sample file; Render generates most of these for you.

You do **not** need extra Telegram credentials to index new posts or stream files up to 20 MB. For larger files, add `TELEGRAM_API_ID` and `TELEGRAM_API_HASH`; this uses the bot account and does not require `/login`. Set `ENABLE_TELEGRAM_INDEXER=true` only when you want to backfill older channel history, which also requires `/login`. Bypass/link-import, user uploads, and rate/timeout tuning are optional features—leave their variables unset if unused.

Add the bot as an administrator in each source channel and approve it with `/addchannel`. The bot indexes new channel posts directly through Telegram's Bot API, so no userbot login or Telegram API ID/hash is needed for ongoing indexing. Telegram's Bot API cannot read old channel history; `/scan` and `/sync` backfills require the optional userbot configured with `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`, `ENABLE_TELEGRAM_INDEXER=true`, and a `/login` session. Without it, new posts continue to be indexed, but historical posts are not fetched.

The bot owner can also send a video to the bot in a private chat. Set `UPLOAD_CHANNEL_ID` to a private channel where the bot is an administrator, then approve that channel with `/addchannel`. The bot copies the upload there and indexes it into the shared Movi4u catalog; only the configured owner can use this intake path.

The owner can monitor an authorized site with `/watch <site_url> [minutes]` (default 10), then manage it with `/watch list`, `/watch pause <site_url>`, `/watch resume <site_url>`, and `/watch remove <site_url>`. The bot records the current page as a baseline, then imports newly discovered post pages through Movi4u's existing ingestion flow; it does not post watcher results to Telegram. Production requires HTTPS and rejects local/private network destinations.

Newly indexed Telegram files stream through the API using the bot token and saved Bot API file ID; small-file streaming does not need Telegram API ID/hash or a userbot session. Telegram's hosted Bot API limits file downloads to 20 MB. For larger files, configure `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` to enable bot-token MTProto streaming; this uses the existing bot account and does not require `/login` or a userbot session. The source bot must be an administrator in the channel. Alternatively, configure `TELEGRAM_BOT_API_BASE_URL` to a reachable local Bot API server and use that base URL for both the bot and API; the local Bot API server itself needs API ID/hash. Older source records without Bot API file IDs can use bot-token MTProto when the bot can access the channel, or be re-indexed. The optional userbot fallback remains available: set `ENABLE_TELEGRAM_STREAMING=true`, configure API ID/hash, and sign in through `/login`; its session is encrypted in MongoDB, so keep `TELEGRAM_SESSION_ENCRYPTION_KEY` (or `AUTH_SESSION_SECRET`) unchanged. Relayed media uses API-host bandwidth; direct hoster playback remains browser-to-hoster.

Users can search indexed titles with `/search` in a private bot chat and choose **Send in Telegram** to have the bot forward an authorized source post from an active approved channel. This forwards the Telegram message; the app does not download and re-upload a copy. **Stream** creates a short-lived signed Movi4u API link that relays byte ranges from Telegram. It is not a permanent public Telegram CDN URL; do not expose or log the signed link.

### Optional settings

Most settings have built-in defaults and are intentionally omitted from `.env.example`. Set advanced variables such as a custom Bot API URL, userbot session, upload channel, or rate/timeout limits only when you need those features. Render supplies the port and public URL and generates its production secrets.

When the optional userbot indexer is configured, it checks approved channel history every 15 minutes by default. It reads the saved userbot session and connects only when there is an indexing job to process; Bot API indexing of new posts remains independent. Change `INDEXER_AUTO_SCAN_INTERVAL_MS` to adjust the interval in milliseconds.

## Local development

Install dependencies:

```powershell
pnpm install
```

Set the local database and credentials in the root `.env` file. The API and bot development scripts load that file. Start each service in its own PowerShell terminal:

```powershell
# API
pnpm --filter @workspace/api-server run dev
```

```powershell
# Web app
$env:PORT = "23175"
$env:BASE_PATH = "/"
pnpm --filter @workspace/movi4u-app run dev
```

```powershell
# Telegram bot
pnpm --filter @workspace/tg-bot run dev
```

The web app proxies `/api` requests to `http://127.0.0.1:8080` by default. Set `API_PROXY_TARGET` to use a different local API address. To run the indexer separately during development:

```powershell
pnpm --filter @workspace/tg-bot indexer
```

Useful checks:

```powershell
pnpm run typecheck
pnpm test
pnpm run build
```

MongoDB integration tests are skipped unless `MONGO_TEST_URI` is set to a dedicated test database.

## Docker

Build and run the combined container after configuring the required production variables:

```powershell
docker build -t movi4u .
docker run --rm --env-file .env -p 8080:8080 movi4u
```

The API and web app are available at `http://localhost:8080`. The health endpoint is `/api/health`; readiness, including the MongoDB check, is `/api/ready`. If any child process exits unexpectedly, the supervisor stops the others so the container can be restarted as a unit. No service-role setting is needed.

## Render deployment

The repository includes `render.yaml` for a single Docker web service:

1. Create a Render Blueprint from this repository.
2. Set `MONGO_URI` in the generated database environment group.
3. Set `TELEGRAM_BOT_TOKEN` and `OWNER_ID`. Add `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` for large-file bot-token MTProto streaming or optional userbot backfills. Set `ENABLE_TELEGRAM_INDEXER=true` only when you want the userbot history indexer.
4. Set `AUTH_OWNER_EMAIL` and `AUTH_OWNER_PASSWORD_HASH`.
5. Set the bypass-provider and TMDB keys if you use those features, then sync and deploy the Blueprint.

Render supplies the service port and public URL and generates the signing secrets. Stop any previous separate bot or indexer deployments before deploying the combined service; multiple pollers using the same bot token can cause Telegram `409` conflicts. A free Render web service can sleep while idle, which also pauses its bot and indexer. Use an always-on service for continuous polling.

## Telegram channel indexing and optional userbot

Add the bot as an administrator in a source channel, then use `/addchannel <id|username|link>` in a private chat. `/channels` lists approved channels; `/removechannel <id>` stops processing their new posts. The bot immediately indexes supported video posts and external HTTP(S) links from approved channels using the Bot API. TMDB matching tolerates small title misspellings when one candidate is clearly stronger, while still rejecting ambiguous or year-conflicting video matches. IMDbKit title correction is enabled by default; set `IMDBKIT_ENABLED=false` to turn it off. TMDB remains the catalog authority.

IMDbKit is an unofficial Python scraper, not an IMDb-supported API. Its own disclaimer warns that scraping may violate IMDb's terms and that commercial use requires permission. Ensure your use is permitted before deploying; Docker installs the Python dependencies, and Heroku requires both the Python and Node.js buildpacks.

The Bot API cannot enumerate channel history or fetch arbitrary old messages. For historical indexing, configure `TELEGRAM_API_ID` and `TELEGRAM_API_HASH`, use `/login` in a private chat, then `/scan` for a full backfill or `/sync` for new history since the checkpoint. This userbot is optional; Bot API streaming is available for newly indexed files, with a local Bot API server needed for files over 20 MB. Use `/account` to inspect the connected account and `/logout` to disconnect it. Keep the session encryption key unchanged while a session is stored. Only import content you have permission to access and stream.

In a private chat, the configured owner can also forward or send a message with embedded or multiple links; the bot sends each extracted URL to the authenticated `/api/bot/ingest` endpoint. Telegram links, private destinations, unsupported hosts, and unapproved channel posts are skipped.

Link ingestion caches bypass results and TMDB/IMDbKit/Watchmode lookups, and limits concurrent bypass requests to protect upstream APIs during bursts. For cache sharing and concurrency coordination across Heroku dynos, attach a Redis add-on and set `REDIS_URL`; without it, the API uses a bounded process-local cache and limiter. Ordinary channel imports use cached bypass results; force-refresh operations continue to bypass the cache.

Bot and source imports reject release metadata tagged with common cam/theatrical-print markers, including CAM/CAMRip, HDCAM, HDTS/HDTC, TS/TC, Telesync/Telecine, SCR/Screener, Workprint, DCP, Pre-DVD, and theater/theatrical-print labels. Short tags such as TS/TC/SCR/WP are matched only in release-tag context to avoid rejecting ordinary titles.

Bot ingestion checks for an exact direct URL first. For a different URL, it treats a source as a duplicate only when it resolves to the same TMDB item and all comparable media metadata matches: file size, normalized resolution, language, codec, container, and episode/part identity. Filename/title and URL differences are ignored; size and resolution must be known, and any conflicting or one-sided metadata prevents heuristic deduplication.

Channels automatically registered by older bot versions are not treated as approved unless `enabled` is explicitly true. Re-add the channels you want with `/addchannel` after deploying this change.

Browser playback depends on the source's codecs and the browser's support; a file extension alone does not guarantee playback.

## Telegram bot commands

| Command | Purpose |
| --- | --- |
| `/movie <title>` | Search for a movie |
| `/series <title>` | Search for a series |
| `/search <title>` | Search movies and series |
| `/trending`, `/popular`, `/genres` | Browse catalog content |
| `/library` | Open the personal library |
| `/web` | Open the web catalog |
| `/import <approved channel link>` | Queue a full history scan of one approved channel, including supported videos and external links; requires the userbot indexer |
| `/import <private post link> \| <title>` | Import one authorized private-channel video |
| `/account` | Show the connected Telegram userbot account |
| `/login`, `/login qr`, `/login sms`, `/logout` | Sign in to, switch, or disconnect your Telegram account |
| `/channels`, `/addchannel`, `/removechannel <id>` | Manage channels the Bot API bot indexes in real time |
| `/scan`, `/sync` | Backfill or sync approved channel history with the optional userbot |
| `/removeunknown` | Preview catalog items without a valid TMDB ID; confirm with `/removeunknown confirm` to permanently remove a batch and its linked sources |
| `/dl <provider>` | Owner-only private-chat command to refresh all active source links for a supported provider (for example, `/dl vcloud`) to direct links while retaining each original provider URL for future refreshes |
| `/delete <title|id|all>` | Owner-only private-chat command to preview deleting one catalog item or the whole media catalog; confirm with `/delete confirm` within 10 minutes, or `/cancel` |

Deleting one item or clearing the media catalog also removes stored streaming/CDN links, alternate URLs, Telegram file references, multipart records, and playback references. It does not delete users, channels, or bot settings; external CDN-hosted files themselves are not deleted.

## MongoDB

Set `MONGO_URI`; the database name defaults to `movi4u` (override `MONGO_DB_NAME` only if you use a different name). API startup initializes MongoDB and creates required indexes. To run the index setup separately:

```powershell
pnpm --filter @workspace/db run indexes
```

To run repository tests, point them at a dedicated test database:

```powershell
$env:MONGO_TEST_URI = "mongodb://127.0.0.1:27017"
$env:MONGO_TEST_DB_NAME = "movi4u_test"
pnpm --filter @workspace/db test
```

## Authentication and security

The API uses HttpOnly session cookies, CSRF protection, bcrypt password hashes, MongoDB-backed session revocation, and signed short-lived playback sessions. Use a bcrypt hash for `AUTH_OWNER_PASSWORD_HASH`; do not store the owner's plain-text password in deployment configuration.

Generate a signing secret locally with Node.js:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

The Render Blueprint generates `AUTH_SESSION_SECRET`, `MEDIA_STREAM_SECRET`, and `CALLBACK_SIGNING_SECRET`. For other production hosts, provide unique secrets of at least 32 characters. Rotate credentials immediately if they are exposed.

## API routes and frontend tests

Owner media source and playback routes include:

```text
GET    /api/media/:mediaId/sources
POST   /api/media/:mediaId/sources
GET    /api/sources/:sourceId
PATCH  /api/sources/:sourceId
DELETE /api/sources/:sourceId
POST   /api/sources/:sourceId/check
GET    /api/sources/:sourceId/status
POST   /api/playback/:mediaId/session
GET    /api/playback/:mediaId/sources
GET    /api/playback/:mediaId/stream/:sourceId
HEAD   /api/playback/:mediaId/stream/:sourceId
```

Frontend detail routes include `/movie/:id`, `/tv/:id`, and `/tv/:id/season/:seasonNumber`. To run browser smoke tests:

```powershell
pnpm --filter @workspace/movi4u-app exec playwright install chromium
pnpm --filter @workspace/movi4u-app test:e2e
```

These tests use mocked API routes and do not verify live MongoDB, Telegram, or media-provider integrations.

## Further operations

See [DEPLOYMENT.md](DEPLOYMENT.md), [HEROKU.md](HEROKU.md), [Procfile](Procfile), [OPERATIONS.md](OPERATIONS.md), [TROUBLESHOOTING.md](TROUBLESHOOTING.md), [render.yaml](render.yaml), and [KOYEB.md](KOYEB.md) for deployment and operations details.
