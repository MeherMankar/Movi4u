# Movi4u

Movi4u is a pnpm monorepo for discovering movies and series, watching selected content in a Telegram Mini App, and using a Telegram bot. It includes a React/Vite web app, an Express API, a grammY Telegram bot, and a Telegram MTProto indexer.

## Features

- Browse trending, popular, and latest movies and series
- Search titles and filter catalog results
- Search and share title details from Telegram
- Open the web player or personal library from Telegram
- Play local video files directly in the browser
- Import supported private-channel videos through an owner-authorized Telegram userbot
- Store watchlist, liked titles, and browser playback history locally

## Monorepo layout

```text
artifacts/
  api-server/       Express API and production static-file server
  movi4u-app/       React 19 and Vite web app
  tg-bot/           grammY Telegram bot
lib/
  api-client-react/ Generated React API client
  api-spec/         OpenAPI specification
  api-zod/          Generated Zod schemas
  db/               MongoDB database package
scripts/            Workspace utility scripts
```

The production container serves the compiled web app and API and starts the Telegram bot and indexer as child processes. The container supervisor stops the other processes if any one exits unexpectedly.

## Requirements

- Node.js 20+
- pnpm 10+
- MongoDB connection string
- Telegram bot token
- Telegram API ID and API hash for the indexer login

## Environment variables

| Variable | Required | Description |
| --- | --- | --- |
| `MONGO_URI` | Yes | MongoDB connection string shared by all processes |
| `MONGO_DB_NAME` | No | Defaults to `movi4u` in the Render Blueprint |
| `TELEGRAM_BOT_TOKEN` | Yes | Bot token issued by [BotFather](https://t.me/BotFather) |
| `TELEGRAM_API_ID` | Yes | Telegram API ID from `my.telegram.org` |
| `TELEGRAM_API_HASH` | Yes | Telegram API hash from `my.telegram.org` |
| `TELEGRAM_USERBOT_SESSION` | No | Optional pre-generated session; normally sign in through the bot with `/login` |
| `AUTH_OWNER_EMAIL` | Yes | Owner login for the web app |
| `AUTH_OWNER_PASSWORD_HASH` | Yes | Bcrypt hash for the owner login |
| `OWNER_ID` | Yes for owner bot commands | Numeric Telegram user ID |
| `TMDB_API_KEY` | Recommended | Metadata and catalog search |
| `BYPASS_API_KEY` | For URL ingestion | Provider key used by the bot and API |
| `AUTH_SESSION_SECRET`, `MEDIA_STREAM_SECRET`, `CALLBACK_SIGNING_SECRET` | Yes in production | Render generates these automatically |
| `PUBLIC_APP_URL`, `PLAYER_URL` | No on Render | Render public URL is detected automatically |
| `PORT` | No on Render | Render supplies the API port |
| `MOVIE_STORAGE_DIR` | No | Imported video and session directory; defaults to `data/movies` |
| `MAX_IMPORTED_VIDEO_BYTES` | No | Maximum imported file size; defaults to 4 GiB |
| `BUY_ME_A_COFFEE_URL` | No | Optional support link shown by the bot |
| `API_PROXY_TARGET` | No | Local API target for the Vite dev server; defaults to `http://127.0.0.1:8080` |

## Local development

Install dependencies:

```bash
pnpm install
```

Create `.env` in the repository root for the Telegram bot:

```env
TELEGRAM_BOT_TOKEN=
TMDB_API_KEY=
PLAYER_URL=http://localhost:23175
OWNER_ID=
```

Start the services in separate terminals:

```bash
PORT=8080 pnpm --filter @workspace/api-server run dev
PORT=23175 BASE_PATH=/ pnpm --filter @workspace/movi4u-app run dev
pnpm --filter @workspace/tg-bot run dev
```

The Vite app proxies `/api` requests to `http://127.0.0.1:8080` by default.

The API server does not automatically load `.env`. Export `TMDB_API_KEY`, `PORT`, and other API variables in the shell before starting it, or add a shell-specific environment loader to the API start command.

Useful checks:

```bash
pnpm run typecheck
pnpm run build
pnpm --filter @workspace/tg-bot test
```

## Docker

Build and run all three processes. Fill the production variables in `.env` first. The indexer waits for you to sign in through `/login` if no session override is configured.

```bash
docker build -t movi4u .
docker run --rm --env-file .env -p 8080:8080 movi4u
```

The API listens on port `8080` and exposes `/api/health`. No service-role variable is needed.

## Render deployment

The repository includes `render.yaml` for one web service running the API, bot, and indexer together. In Render:

1. Create a Blueprint from this repository.
2. Set the shared MongoDB URI, bypass-provider key, and TMDB key in the generated environment groups.
3. Set the Telegram bot token, owner ID, Telegram API ID/hash, plus the web owner email and password hash.
4. Sync the Blueprint and deploy; Render generates the internal signing secrets and supplies the public service URL.

Stop the old separate bot and indexer services before deploying this combined setup, or the bot may poll twice and report a Telegram `409` conflict. A free Render web service can sleep when idle; while it sleeps, the bot and indexer stop too, so use an always-on plan if they must run continuously.

## Private-channel imports

The indexer uses your authorized Telegram account to scan channels. Start a private chat with the bot and use `/login`; complete the OTP/2FA prompts. The bot saves the session in the shared application data directory, and the indexer picks it up automatically. The session file may be lost when an ephemeral host restarts; log in again after that, or configure persistent storage. Never share or commit the session. Private imports also require `ENABLE_TELEGRAM_STREAMING=true`.

Supported references include authorized video documents with common containers. Browser playback still depends on browser codec support; MKV does not guarantee native browser compatibility.

Import only content you are authorized to stream. Telegram watch links require server-side streaming configuration and do not expose the MTProto session.

## Telegram commands

| Command | Purpose |
| --- | --- |
| `/movie <title>` | Search for a movie |
| `/series <title>` | Search for a series |
| `/search <title>` | Search both types |
| `/trending`, `/popular`, `/genres` | Browse TMDB catalog content |
| `/library` | Open the personal library Mini App |
| `/web` | Open the web catalog |
| `/import <link> \| <title>` | Import an authorized private-channel video |
| `/login`, `/login qr`, `/login sms`, `/logout` | Sign in to or disconnect your Telegram user account |

## Storage and privacy

The web library is stored in browser local storage and is not synchronized across devices or Telegram accounts. It includes Continue watching, Watchlist, and Liked shelves.

New Telegram imports store only a refreshable Telegram message reference and metadata. Complete movie files are not downloaded or stored permanently by the application server.

## MongoDB setup

Set `MONGO_URI` for the combined process and use `MONGO_DB_NAME=movi4u` unless you need another database. API startup initializes MongoDB and creates required indexes before listening. Run the index setup separately when needed:

```bash
pnpm --filter @workspace/db run indexes
```

To run isolated MongoDB repository tests against a dedicated test database:

```bash
MONGO_TEST_URI=mongodb://127.0.0.1:27017 MONGO_TEST_DB_NAME=movi4u_test pnpm --filter @workspace/db test
```

## Telegram indexing worker

The Docker container starts the API, bot, and indexer together; no `RUN_*` or service-role variables are needed. The indexer waits for `/login` to create a session if one is not configured. Deploy only one combined container for a given bot token.

For local development, the indexer can also be started separately:

```bash
pnpm --filter @workspace/tg-bot indexer
```

## Authentication and security

The API uses HttpOnly session cookies, a browser-readable CSRF cookie, bcrypt password hashes, MongoDB-backed session revocation, and HMAC-signed short-lived playback sessions.

Production requires the owner credentials below. Render generates the signing secrets automatically; set them manually only for other hosting providers.

```env
AUTH_SESSION_SECRET=<32+ random characters>
AUTH_OWNER_EMAIL=<owner email>
AUTH_OWNER_PASSWORD_HASH=<bcrypt hash>
MEDIA_STREAM_SECRET=<32+ random characters>
SESSION_TTL_SECONDS=28800
MONGO_URI=<MongoDB URI>
```

The Telegram bot also requires `CALLBACK_SIGNING_SECRET`; Render generates it for the combined service.

Generate the owner password hash with a Node.js command that uses bcrypt:

```bash
node -e "console.log(require('bcryptjs').hashSync(process.env.PASSWORD, 12))"
```

Generate secrets with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Public endpoints remain catalogue-only. Administrative and playback-history operations require authentication; owner operations require the `owner` role. Arbitrary URL proxy routes and legacy local media playback return `410 Gone`.

## Media source management

Owner accounts can register Telegram or direct HTTP/HTTPS sources through:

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

Direct source URLs and Telegram references are stored in MongoDB. Public source listings expose display metadata only. Direct streams validate redirects and private-network destinations before fetching.

## Frontend detail routes and browser tests

The frontend exposes:

```text
/movie/:id
/tv/:id
/tv/:id/season/:seasonNumber
```

Movie, TV and season detail components are lazy-loaded. Playwright smoke tests can run with:

```bash
pnpm --filter @workspace/movi4u-app exec playwright install chromium
pnpm --filter @workspace/movi4u-app test:e2e
```

E2E tests use mocked API routes and do not represent live MongoDB, Telegram or media-provider integration.

## Production operations

See `DEPLOYMENT.md`, `OPERATIONS.md`, `TROUBLESHOOTING.md`, `render.yaml`, and `KOYEB.md` for production deployment.
