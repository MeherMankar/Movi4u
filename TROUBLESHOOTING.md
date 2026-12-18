# Troubleshooting

## Container exits during startup

The supervisor stops the container if any of the three child processes fails. Check logs for the first child error:

- API: MongoDB URI/database name, port, public URL, and owner/signing secrets
- Bot: `TELEGRAM_BOT_TOKEN` and production `CALLBACK_SIGNING_SECRET`
- Indexer: `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`, and MongoDB connectivity

If the indexer logs that it is waiting for `/login`, sign in to your Telegram account through the bot in a private chat. The indexer will load the session saved by the bot.

## Bot does not answer

Confirm the combined container logs `[supervisor] started api, bot, indexer`. Check for an invalid bot token or a Telegram `409` conflict; a `409` means an old or duplicate service is still polling with the same token. Plain URL and forwarded-link ingestion are owner-only and only run in a private chat when the sender ID matches `OWNER_ID`. If forwarded links fail, verify `BOT_INGEST_KEY` is configured and `API_BASE_URL` points to the API's `/api` base.

## Readiness returns 503

The API is alive but MongoDB ping failed. Check Atlas/network credentials and connection logs.

## Telegram session expired

Use `/logout` and then `/login` in a private chat with the bot to refresh the session. Ephemeral hosting filesystems may lose it on restart; configure persistent storage or sign in again. Never share or commit the session.

## Docker build fails

Run `pnpm install --frozen-lockfile --ignore-scripts` and build with `PORT=3000 BASE_PATH=/`.
