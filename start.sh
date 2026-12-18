#!/bin/sh

api_pid=""
bot_pid=""
indexer_pid=""

shutdown() {
  signal="$1"
  [ -n "$bot_pid" ] && kill "-$signal" "$bot_pid" 2>/dev/null || true
  [ -n "$indexer_pid" ] && kill "-$signal" "$indexer_pid" 2>/dev/null || true
  [ -n "$api_pid" ] && kill "-$signal" "$api_pid" 2>/dev/null || true

  timeout_seconds="${SHUTDOWN_TIMEOUT_SECONDS:-15}"
  elapsed=0
  while [ "$elapsed" -lt "$timeout_seconds" ]; do
    alive=0
    [ -n "$bot_pid" ] && kill -0 "$bot_pid" 2>/dev/null && alive=1
    [ -n "$indexer_pid" ] && kill -0 "$indexer_pid" 2>/dev/null && alive=1
    [ -n "$api_pid" ] && kill -0 "$api_pid" 2>/dev/null && alive=1
    [ "$alive" -eq 0 ] && exit 0
    sleep 1
    elapsed=$((elapsed + 1))
  done

  [ -n "$bot_pid" ] && kill -KILL "$bot_pid" 2>/dev/null || true
  [ -n "$indexer_pid" ] && kill -KILL "$indexer_pid" 2>/dev/null || true
  [ -n "$api_pid" ] && kill -KILL "$api_pid" 2>/dev/null || true
  exit 1
}

trap 'shutdown TERM' TERM
trap 'shutdown INT' INT

role_output="$(node scripts/serviceRoles.mjs --shell)" || exit $?
eval "$role_output"
echo "[start] service role: $MOVI4U_SERVICE_ROLE"

case "$MOVI4U_SERVICE_ROLE" in
api)
  node --enable-source-maps artifacts/api-server/dist/index.mjs &
  api_pid=$!
  wait "$api_pid"
  ;;
bot)
  node artifacts/tg-bot/src/bot.mjs &
  bot_pid=$!
  wait "$bot_pid"
  ;;
indexer)
  node artifacts/tg-bot/src/indexer.mjs &
  indexer_pid=$!
  wait "$indexer_pid"
  ;;
*)
  echo "Invalid resolved service role." >&2
  exit 1
  ;;
esac
