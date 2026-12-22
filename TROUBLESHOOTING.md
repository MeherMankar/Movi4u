# Troubleshooting

## Container exits during startup

The supervisor stops the container if a started child process fails. Check logs for the first child error:

- API: MongoDB URI/database name, port, public URL, and owner/signing secrets
- Bot: `TELEGRAM_BOT_TOKEN` and production `CALLBACK_SIGNING_SECRET`
- Optional userbot indexer: `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`, a `/login` session, and MongoDB connectivity

Without API ID/hash credentials the userbot indexer is skipped; the bot still indexes new posts from approved channels where it is an administrator. The Bot API cannot backfill old channel history. To enable `/scan` and `/sync`, configure the optional credentials and sign in through `/login`.

## Bot does not answer

Confirm the combined container logs `[supervisor] started api, bot` (and `indexer` only when userbot credentials are configured). Check for an invalid bot token or a Telegram `409` conflict; a `409` means an old or duplicate service is still polling with the same token. Plain URL and forwarded-link ingestion are owner-only and only run in a private chat when the sender ID matches `OWNER_ID`. If forwarded links fail, verify `BOT_INGEST_KEY` is configured and the API process is running. On Heroku, the bot uses the local API at `127.0.0.1:$PORT`; for a separately deployed bot, set `BOT_INGEST_API_BASE_URL` to the reachable API's `/api` base. If channel posts are not indexed, confirm the bot is an administrator and the channel is listed by `/channels`.

For private video uploads, confirm the sender matches `OWNER_ID`, `UPLOAD_CHANNEL_ID` identifies a private channel, the bot is an administrator there, and `/channels` shows it as active. A TMDB-unmatched filename is not added to the catalog.

## Readiness returns 503

The API is alive but MongoDB ping failed. Check Atlas/network credentials and connection logs.

## Telegram session expired

Use `/logout` and then `/login` in a private chat with the bot to refresh the session. Ephemeral hosting filesystems may lose it on restart; configure persistent storage or sign in again. Never share or commit the session.

## Docker build fails

Run `pnpm install --frozen-lockfile --ignore-scripts` and build with `PORT=3000 BASE_PATH=/`.
