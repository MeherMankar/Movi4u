# Heroku deployment

Deploy Movi4u on the Heroku-24 Node.js buildpack. This repository's `packageManager` field selects pnpm; `Procfile` starts the API, website, and Telegram bot under the existing supervisor. The userbot history indexer is optional and starts only when `ENABLE_TELEGRAM_INDEXER=true` and Telegram API credentials are configured. Heroku's Container stack and `heroku.yml` are not used.

## Configure the app

Create the Heroku app and connect the repository:

```sh
heroku create <app-name>
heroku buildpacks:set heroku/nodejs --app <app-name>
heroku buildpacks:add heroku/python --index 1 --app <app-name>
heroku git:remote --app <app-name>
```

The Python buildpack installs the pinned IMDbKit dependencies from `requirements.txt`; the Node.js buildpack remains enabled for the site and bot.

Verify the configured buildpacks with `heroku buildpacks --app <app-name>`; `heroku/python` must be listed before `heroku/nodejs`. If logs report `spawn python3 ENOENT`, the Python buildpack is missing or its interpreter is not on the dyno `PATH`. The IMDbKit bridge tries `IMDBKIT_PYTHON_COMMAND`, `PYTHON`, and the standard `python3`/`python` commands; when using a custom interpreter path, set `IMDBKIT_PYTHON_COMMAND` to that executable.

Set these config vars in the Heroku Dashboard or with `heroku config:set KEY=value --app <app-name>`:

| Config var | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `PUBLIC_APP_URL` | `https://<app-name>.herokuapp.com` (or your custom HTTPS domain, without a trailing slash) |
| `MONGO_URI` | URI for your external MongoDB database |
| `AUTH_OWNER_EMAIL` | Owner account email |
| `AUTH_OWNER_PASSWORD_HASH` | Bcrypt hash for the owner account password |
| `AUTH_SESSION_SECRET` | Unique random secret, at least 32 characters |
| `MEDIA_STREAM_SECRET` | A different unique random secret, at least 32 characters |
| `TELEGRAM_BOT_TOKEN` | Token from BotFather |
| `OWNER_ID` | Numeric Telegram user ID |
| `CALLBACK_SIGNING_SECRET` | Unique random secret |
| `TMDB_API_KEY` | TMDB API key for metadata and title matching |
| `IMDBKIT_ENABLED` | IMDbKit title-correction fallback; default `true`, set `false` to disable. Use only where permitted by IMDb's terms. |

Generate a different secret for each secret-valued config var; for example, run this locally and set its output in Heroku:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Most other settings are optional: `MONGO_DB_NAME` defaults to `movi4u`; `PLAYER_URL` uses `PUBLIC_APP_URL`; and `BYPASS_API_URL` and `BYPASS_TIMEOUT_MS` have built-in defaults. Bypass requests default to 20 seconds and are capped at 22 seconds so a slow provider returns before Heroku's 30-second request limit. Do not configure those four unless you need overrides. `BOT_INGEST_KEY` and `BYPASS_API_KEY` are only needed for external link ingestion; Telegram video indexing and playback do not use them.

The combined Heroku dyno routes bot ingestion to its local API using Heroku's assigned `PORT`; `API_BASE_URL` does not override this internal route. If you intentionally run the bot separately from the API, set `BOT_INGEST_API_BASE_URL` to the reachable API base ending in `/api`.

Set `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` only for files above 20 MB or historical indexing. For history backfills, also set `ENABLE_TELEGRAM_INDEXER=true` and sign in with `/login`. `TELEGRAM_SESSION_ENCRYPTION_KEY` is optional for a new setup because it falls back to `AUTH_SESSION_SECRET`; **keep its current value if an existing userbot session was encrypted with it**, or sign in again after changing/removing it. `UPLOAD_CHANNEL_ID`, `TELEGRAM_BOT_API_BASE_URL`, and `WATCHMODE_API_KEY` are feature-specific optional settings.

The owner can manage site update watchers with `/watch <site_url> [minutes]` (default 10), `/watch list`, `/watch pause <site_url>`, `/watch resume <site_url>`, and `/watch remove <site_url>`. Production accepts HTTPS URLs directly and rejects local/private network destinations. Newly discovered post URLs are imported into Movi4u through the existing ingestion flow; watcher results are not sent to Telegram. Watchers run inside the bot process, so continuous polling requires an always-on dyno.

Heroku supplies `PORT` and `NODE_ENV` at runtime; **remove any manually configured `PORT` variable** so the app binds to the dyno's assigned port. Locally the API port defaults to `8080`. `DEPLOYMENT_ENV` defaults from `NODE_ENV`. Vite uses build-only defaults for `PORT` and `BASE_PATH`, so the build does not depend on runtime dyno settings.

## Optional Telegram file streaming

The app can stream newly indexed Telegram media through the Heroku web dyno using the existing bot token and Bot API `file_id`; files up to Telegram's hosted Bot API limit need no API ID/hash or userbot login. This relays media bytes through Heroku and consumes Heroku bandwidth; direct hoster sources continue to play directly in the browser.

Telegram's hosted Bot API only allows downloads up to 20 MB. For larger files, configure `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` on Movi4u to enable bot-token MTProto streaming; it uses the existing bot account, needs no `/login` userbot session, and works with sources the bot can access. Alternatively, run a local Bot API server reachable by the web dyno and set `TELEGRAM_BOT_API_BASE_URL`; the bot and API both use this URL, and the local Bot API server itself needs API ID/hash. Older indexed sources can use bot-token MTProto if the bot can access the channel.

The optional userbot backfill indexer starts only when `ENABLE_TELEGRAM_INDEXER=true`; configure API ID/hash and sign in through `/login`. The userbot streaming fallback can also be enabled with `ENABLE_TELEGRAM_STREAMING=true`. On Heroku, userbot session use is delayed by 60 seconds after dyno startup, including when `TELEGRAM_USERBOT_SESSION` is configured, to allow an old dyno to shut down first. Override with `TELEGRAM_SESSION_STARTUP_DELAY_MS` (0–120000); a duplicate-session response during indexer startup is retried with increasing delays, without deleting the saved session. These measures do not make multiple continuously running dynos safe. Keep `TELEGRAM_SESSION_ENCRYPTION_KEY` unchanged while a session is stored. `MAX_CONCURRENT_STREAMS` defaults to 4; lower it to limit simultaneous streams.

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

Run only one web dyno for each bot token and Telegram user session; multiple dynos would start duplicate bot polling and can connect the same userbot session from multiple workers, causing Telegram's `AUTH_KEY_DUPLICATED` error. An indexer startup or runtime failure no longer takes down the API and bot, but the history backfill remains unavailable until the Telegram session conflict is resolved. Heroku's filesystem is ephemeral, so keep persistent application data in MongoDB or another external store.
