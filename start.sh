#!/bin/sh

api_pid=""
bot_pid=""
indexer_pid=""

shutdown() {
  signal="$1"
  [ -n "$bot_pid" ] && kill "-$signal" "$bot_pid" 2>/dev/null || true
  [ -n "$indexer_pid" ] && kill "-$signal" "$indexer_pid" 2>/dev/null || true
  [ -n "$api_pid" ] && kill "-$signal" "$api_pid" 2>/dev/null || true
  exit 0
}

trap 'shutdown TERM' TERM
trap 'shutdown INT' INT

# Bot polling is disabled unless explicitly enabled or left at the compatible default.
if [ "${RUN_BOT:-${ENABLE_TELEGRAM_BOT:-true}}" = "true" ]; then
  node artifacts/tg-bot/src/bot.mjs &
  bot_pid=$!
fi

if [ "${RUN_INDEXER:-${ENABLE_TELEGRAM_INDEXER:-false}}" = "true" ]; then
  node artifacts/tg-bot/src/indexer.mjs &
  indexer_pid=$!
fi

if [ "${RUN_API:-true}" = "false" ]; then
  status=0
  if [ -n "$bot_pid" ]; then
    wait "$bot_pid" || status=$?
  fi
  if [ -n "$indexer_pid" ]; then
    wait "$indexer_pid" || status=$?
  fi
  exit "$status"
fi

# Start the API server in the foreground (main process — handles health checks)
node --enable-source-maps artifacts/api-server/dist/index.mjs &
api_pid=$!
wait "$api_pid"
