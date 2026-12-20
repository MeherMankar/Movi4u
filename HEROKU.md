# Heroku deployment

Movi4u deploys to Heroku as one Docker-based `web` dyno. The container runs the API, website, Telegram bot, and indexer together. Use an external MongoDB service; Heroku does not provide the database for this app.

## Configure the app

Install the Heroku CLI, then create the app and select the Container stack:

```sh
heroku create <app-name>
heroku stack:set container --app <app-name>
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
| `TELEGRAM_BOT_TOKEN` | Token from BotFather |
| `OWNER_ID` | Numeric Telegram user ID |
| `TELEGRAM_API_ID` / `TELEGRAM_API_HASH` | Telegram API credentials |
| `CALLBACK_SIGNING_SECRET` | Unique random secret |
| `TELEGRAM_SESSION_ENCRYPTION_KEY` | Unique encryption key; keep it unchanged after login |
| `BOT_INGEST_KEY` | Unique secret for the bot-ingest API |
| `BYPASS_API_KEY` | Provider key used for URL bypass and ingestion |
| `TMDB_API_KEY` | TMDB API key for metadata and title matching |

Generate a different secret for each secret-valued config var; for example, run this locally and set its output in Heroku:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Heroku supplies `PORT` at runtime. Do not set it as a config var. The web server listens on that port.

## Deploy

Push the branch containing `heroku.yml` to the Heroku Git remote:

```sh
git push heroku HEAD:main
```

The manifest builds the root `Dockerfile` and runs `./start.sh`, which supervises all three services. Check startup with:

```sh
heroku logs --tail --app <app-name>
```

Run only one web dyno for each bot token and Telegram user session; multiple dynos would start duplicate bot polling and indexer processes. Heroku's filesystem is ephemeral, so keep persistent application data in MongoDB or another external store.
