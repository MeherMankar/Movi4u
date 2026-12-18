#!/bin/sh

api_pid=""
bot_pid=""
indexer_pid=""

shutdown() {
  signal="$1"
  [ -n "$bot_pid" ]     && kill "-$signal" "$bot_pid"     2>/dev/null || true
  [ -n "$indexer_pid" ] && kill "-$signal" "$indexer_pid" 2>/dev/null || true
  [ -n "$api_pid" ]     && kill "-$signal" "$api_pid"     2>/dev/null || true
  exit 0
}

trap 'shutdown TERM' TERM
trap 'shutdown INT'  INT

# ── Determine which roles to run ─────────────────────────────────────────────
# Support new canonical MOVI4U_SERVICE_ROLE, legacy RUN_* vars, or default
# (run api + bot together on a single instance).

ROLE="${MOVI4U_SERVICE_ROLE:-}"

# Legacy RUN_* overrides if MOVI4U_SERVICE_ROLE is not set
if [ -z "$ROLE" ]; then
  if   [ "${RUN_BOT:-false}"     = "true" ]; then ROLE="bot"
  elif [ "${RUN_INDEXER:-false}" = "true" ]; then ROLE="indexer"
  elif [ "${RUN_API:-true}"      = "true" ]; then ROLE="api"
  fi
fi

# Legacy ENABLE_* vars
if [ -z "$ROLE" ]; then
  if   [ "${ENABLE_TELEGRAM_BOT:-false}"     = "true" ]; then ROLE="bot"
  elif [ "${ENABLE_TELEGRAM_INDEXER:-false}" = "true" ]; then ROLE="indexer"
  fi
fi

case "$ROLE" in
  api)
    node --enable-source-maps artifacts/api-server/dist/index.mjs
    ;;
  bot)
    node artifacts/tg-bot/src/bot.mjs
    ;;
  indexer)
    node artifacts/tg-bot/src/indexer.mjs
    ;;
  *)
    # Default: run API + bot together on a single instance
    node artifacts/tg-bot/src/bot.mjs &
    bot_pid=$!
    node --enable-source-maps artifacts/api-server/dist/index.mjs &
    api_pid=$!
    wait "$api_pid"
    ;;
esac
