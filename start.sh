#!/bin/sh
# Bot polling is disabled unless explicitly enabled or left at the compatible default.
if [ "${RUN_BOT:-${ENABLE_TELEGRAM_BOT:-true}}" = "true" ]; then
  node artifacts/tg-bot/src/bot.mjs &
fi

if [ "${RUN_INDEXER:-${ENABLE_TELEGRAM_INDEXER:-false}}" = "true" ]; then
  node artifacts/tg-bot/src/indexer.mjs &
fi

if [ "${RUN_API:-true}" = "false" ]; then
  wait
  exit 0
fi

# Start the API server in the foreground (main process — handles health checks)
node --enable-source-maps artifacts/api-server/dist/index.mjs
