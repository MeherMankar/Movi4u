#!/bin/sh
# Bot polling is disabled unless explicitly enabled or left at the compatible default.
if [ "${ENABLE_TELEGRAM_BOT:-true}" != "false" ]; then
  node artifacts/tg-bot/src/bot.mjs &
fi

# Start the API server in the foreground (main process — handles health checks)
node --enable-source-maps artifacts/api-server/dist/index.mjs
