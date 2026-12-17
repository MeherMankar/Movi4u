# Movi4u

Movi4u is a pnpm monorepo for discovering movies and series, watching selected content in a Telegram Mini App, and using a Telegram bot. It includes a React/Vite web app, an Express API, and a grammY Telegram bot.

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

The production container serves the compiled web app and API from the Express server, while `start.sh` runs the Telegram bot alongside it.

## Requirements

- Node.js 20+
- pnpm 10+
- A Telegram bot token
- A TMDB API key for catalog and trending features

## Environment variables

| Variable | Required | Description |
| --- | --- | --- |
| `TELEGRAM_BOT_TOKEN` | Yes | Bot token issued by [BotFather](https://t.me/BotFather) |
| `TMDB_API_KEY` | For catalog browsing | Server-side TMDB API key |
| `PLAYER_URL` | Recommended | Public web app URL used to create Watch links |
| `OWNER_ID` | For imports | Numeric Telegram user ID allowed to import videos |
| `PORT` | No | API port; defaults to `8080` in the Docker image |
| `NODE_ENV` | No | Set to `production` for Docker and static frontend serving |
| `TELEGRAM_API_ID` | For private imports | Telegram API ID from `my.telegram.org` |
| `TELEGRAM_API_HASH` | For private imports | Telegram API hash from `my.telegram.org` |
| `TELEGRAM_USERBOT_SESSION` | No | Pre-generated userbot session string |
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

Build and run the complete application:

```bash
docker build -t movi4u .

docker run --rm \
  -p 8080:8080 \
  -e TELEGRAM_BOT_TOKEN=your_bot_token \
  -e TMDB_API_KEY=your_tmdb_key \
  -e PLAYER_URL=https://your-domain.example/ \
  -e OWNER_ID=your_numeric_user_id \
  movi4u
```

The combined service listens on port `8080` and exposes `/api/health` as its health endpoint.

## Render deployment

The repository includes `render.yaml` for a Docker Blueprint deployment. In Render:

1. Create a Blueprint from this repository.
2. Set `TELEGRAM_BOT_TOKEN`.
3. Set `TMDB_API_KEY` if catalog browsing is required.
4. Deploy once, then set `PLAYER_URL` to the public service URL.
5. Redeploy after changing `PLAYER_URL`.

No persistent media disk is required for new Telegram imports.

## Private-channel imports

The optional userbot indexes authorized private-channel references that the logged-in account can access. It is restricted to `OWNER_ID` and private bot chats.

1. Set `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`, `TELEGRAM_USERBOT_SESSION`, `OWNER_ID`, `PLAYER_URL`, and `ENABLE_TELEGRAM_STREAMING=true`.
2. Run `/login` in a private chat with the bot.
3. Complete the phone, QR, or SMS login flow shown by the bot.
4. Send `/import https://t.me/c/<channel>/<message> | Movie title`.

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
| `/login`, `/login qr`, `/login sms`, `/logout` | Manage the optional userbot session |

## Storage and privacy

The web library is stored in browser local storage and is not synchronized across devices or Telegram accounts. It includes Continue watching, Watchlist, and Liked shelves.

New Telegram imports store only a refreshable Telegram message reference and metadata. Complete movie files are not downloaded or stored permanently by the application server.

## MongoDB setup

Set `MONGO_URI` and `MONGO_DB_NAME` for API and Telegram workers. API startup initializes MongoDB and creates required indexes before listening. Run the index setup separately when needed:

```bash
pnpm --filter @workspace/db run indexes
```

To run isolated MongoDB repository tests against a dedicated test database:

```bash
MONGO_TEST_URI=mongodb://127.0.0.1:27017 MONGO_TEST_DB_NAME=movi4u_test pnpm --filter @workspace/db test
```

## Telegram indexing worker

The API, grammY bot, and MTProto indexer are separate process roles:

```env
RUN_API=true
RUN_BOT=false
RUN_INDEXER=false
INDEXER_CONCURRENCY=1
INDEXER_POLL_INTERVAL_MS=5000
INDEXER_HEARTBEAT_INTERVAL_MS=15000
INDEXER_LEASE_TTL_MS=60000
INDEXER_BATCH_SIZE=100
```

Run only one bot worker for the same Telegram bot token. Run only one or a bounded set of indexers sharing the same authorized MTProto session. Start the indexer with:

```bash
pnpm --filter @workspace/tg-bot indexer
```

## Authentication and security

The API uses HttpOnly session cookies, a browser-readable CSRF cookie, bcrypt password hashes, MongoDB-backed session revocation, and HMAC-signed short-lived playback sessions.

Production requires:

```env
AUTH_SESSION_SECRET=<32+ random characters>
AUTH_OWNER_EMAIL=<owner email>
AUTH_OWNER_PASSWORD_HASH=<bcrypt hash>
MEDIA_STREAM_SECRET=<32+ random characters>
SESSION_TTL_SECONDS=28800
MONGO_URI=<MongoDB URI>
```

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
