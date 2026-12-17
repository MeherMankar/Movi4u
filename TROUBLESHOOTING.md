# Troubleshooting

## API exits during startup

Check `MONGO_URI`, `PORT`, production secrets, and MongoDB network access.

## Readiness returns 503

The API process is alive but MongoDB ping failed. Check Atlas/network credentials and connection logs.

## Bot does not answer

Confirm `RUN_BOT=true`, `TELEGRAM_BOT_TOKEN`, and that no second bot process is polling the same token.

## Indexer does not process jobs

Confirm `RUN_INDEXER=true`, `TELEGRAM_USERBOT_SESSION`, `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`, and MongoDB connectivity.

## Telegram session expired

Generate/reconnect the session with the existing auth workflow or `pnpm --filter @workspace/tg-bot auth:userbot`, then redeploy the session through secrets/persistent storage. Never commit it.

## Docker build fails

Run `pnpm install --frozen-lockfile --ignore-scripts` and build with `PORT=3000 BASE_PATH=/`.
