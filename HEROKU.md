# Heroku deployment

Deploy Movi4u on the Heroku-24 Node.js buildpack. This repository's `packageManager` field selects pnpm; `Procfile` starts the API, website, and Telegram bot under the existing supervisor. The userbot history indexer is optional and starts only when `ENABLE_TELEGRAM_INDEXER=true` and Telegram API credentials are configured. Heroku's Container stack and `heroku.yml` are not used.

## Configure the app

Create the Heroku app and connect the repository:

```sh
heroku create <app-name>
heroku buildpacks:set heroku/nodejs --app <app-name>
heroku git:remote --app <app-name>
```

Set these config vars in the Heroku Dashboard or with `heroku config:set KEY=value --app <app-name>`:

| Config var | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `DEPLOYMENT_ENV` | `production` |
| `PUBLIC_APP_URL` | `https://<app-name>.herokuapp.com` (or your custom HTTPS domain, without a trailing slash) |
| `PLAYER_URL` | Same public app URL, used for Telegram Mini App links |
| `MONGO_URI` | URI for your external MongoDB database |
| `MONGO_DB_NAME` | `movi4u` |
| `AUTH_OWNER_EMAIL` | Owner account email |
| `AUTH_OWNER_PASSWORD_HASH` | Bcrypt hash for the owner account password |
| `AUTH_SESSION_SECRET` | Unique random secret, at least 32 characters |
| `MEDIA_STREAM_SECRET` | A different unique random secret, at least 32 characters |
| `STREAM_STARTUP_TIMEOUT_MS` | Optional upstream startup budget; defaults to `20000` and is capped at `25000` to stay below Heroku's 30-second router timeout |
| `TELEGRAM_BOT_TOKEN` | Token from BotFather |
| `OWNER_ID` | Numeric Telegram user ID |
| `UPLOAD_CHANNEL_ID` | Optional private channel ID for owner-only video uploads in a bot DM; approve it with `/addchannel` |
| `TELEGRAM_API_ID` / `TELEGRAM_API_HASH` | Optional for Bot API-sized files; enable large-file bot-token MTProto streaming and userbot backfills |
| `ENABLE_TELEGRAM_INDEXER` | Set to `true` only to run the optional userbot history indexer |
| `CALLBACK_SIGNING_SECRET` | Unique random secret |
| `TELEGRAM_SESSION_ENCRYPTION_KEY` | Optional for userbot login; keep it unchanged while a session is stored |
| `TELEGRAM_BOT_API_BASE_URL` | Optional local Bot API server URL as an alternative for files larger than the hosted 20 MB limit |
| `BOT_INGEST_KEY` | Unique secret for the bot-ingest API |
| `BYPASS_API_KEY` | Provider key used for URL bypass and ingestion |
| `TMDB_API_KEY` | TMDB API key for metadata and title matching |

Generate a different secret for each secret-valued config var; for example, run this locally and set its output in Heroku:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Heroku supplies `PORT` at runtime; do not set it as a config var. Vite uses build-only defaults for `PORT` and `BASE_PATH`, so the build does not depend on runtime dyno settings.

## Optional Telegram file streaming

The app can stream newly indexed Telegram media through the Heroku web dyno using the existing bot token and Bot API `file_id`; files up to Telegram's hosted Bot API limit need no API ID/hash or userbot login. This relays media bytes through Heroku and consumes Heroku bandwidth; direct hoster sources continue to play directly in the browser.

Telegram's hosted Bot API only allows downloads up to 20 MB. For larger files, configure `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` on Movi4u to enable bot-token MTProto streaming; it uses the existing bot account, needs no `/login` userbot session, and works with sources the bot can access. Alternatively, run a local Bot API server reachable by the web dyno and set `TELEGRAM_BOT_API_BASE_URL`; the bot and API both use this URL, and the local Bot API server itself needs API ID/hash. Older indexed sources can use bot-token MTProto if the bot can access the channel.

The optional userbot backfill indexer starts only when `ENABLE_TELEGRAM_INDEXER=true`; configure API ID/hash and sign in through `/login`. The userbot streaming fallback can also be enabled with `ENABLE_TELEGRAM_STREAMING=true`. The API reads the encrypted session from MongoDB; keep `TELEGRAM_SESSION_ENCRYPTION_KEY` unchanged while a session is stored. `MAX_CONCURRENT_STREAMS` defaults to 4; lower it to limit simultaneous streams.

## Deploy

Push the branch containing these changes to Heroku:

```sh
git push heroku HEAD:main
```

The Node.js buildpack runs `heroku-postbuild`. That script explicitly runs the workspace build before copying the compiled UI into the API's static directory. The `Procfile` then starts the combined services. Check startup with:

```sh
heroku logs --tail --app <app-name>
```

The API binds Heroku's `PORT` before MongoDB/index initialization finishes, so the static site can respond during database bootstrap. Compare the `Server listening` and `MongoDB initialized` log entries to see how long initialization takes; `/api/ready` reports database readiness.

Run only one web dyno for each bot token and Telegram user session; multiple dynos would start duplicate bot polling and, when configured, indexer processes. Heroku's filesystem is ephemeral, so keep persistent application data in MongoDB or another external store.
