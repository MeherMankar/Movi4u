# Deployment

## Combined Docker service

The Docker image starts the API/web app, Telegram bot, and Telegram indexer in one container. No service-role or `RUN_*` variables are used. If any process exits unexpectedly, the supervisor stops the others and exits so the host can restart the container.

The combined service requires:

- `MONGO_URI` and `MONGO_DB_NAME` (defaults to `movi4u` in the Render Blueprint)
- `TELEGRAM_BOT_TOKEN`, `OWNER_ID`, `TELEGRAM_API_ID`, and `TELEGRAM_API_HASH`
- `AUTH_OWNER_EMAIL` and `AUTH_OWNER_PASSWORD_HASH`
- `BYPASS_API_KEY` for bot URL ingestion
- Production signing secrets, including `TELEGRAM_SESSION_ENCRYPTION_KEY`; Render generates these in the Blueprint

Render also supplies the API port and public URL. Its shared environment groups avoid entering MongoDB, bypass, and TMDB credentials separately for each process.

Sign in to the user account through the bot's `/login` command; the session is encrypted in MongoDB so it survives container restarts and redeploys. The indexer reads this persistent copy and can migrate an existing session file on first start. Keep `TELEGRAM_SESSION_ENCRYPTION_KEY` unchanged or the stored session cannot be decrypted. Use `/account` in the bot's private chat to see which Telegram account is connected; `/logout` disconnects it so `/login` can connect a different account. Only one userbot account is supported at a time. Run only one combined deployment for a Telegram bot token. Stop any previous separate bot/indexer services before deploying this configuration, or Telegram polling can conflict.

The indexer automatically syncs only channels explicitly approved with `/addchannel` (or added by the owner through the API) every 15 minutes by default. In the bot's private chat, use `/addchannel`, then forward a post from the channel or send its `t.me` link, username, or numeric ID. `/channels` lists accessible chats without approving them; use `/removechannel` to remove one from the scan list. Set `INDEXER_AUTO_SCAN_INTERVAL_MS` to change the interval in milliseconds.

For approved channels, the indexer also extracts up to five external HTTP(S) links per post and sends them to `/api/bot/ingest`; successful bypass results are saved to the catalog. `BOT_INGEST_KEY` must be available to the API and indexer processes (the Render Blueprint generates it). Unsupported links are skipped. A temporary ingest/API failure leaves the channel checkpoint unchanged so links can be retried on the next sync.

`TMDB_API_KEY` is required for catalog additions from channel media and links. The bot saves an item only when TMDB returns a confident title match (including a compatible release year when one is present); unverified titles are skipped. TMDB outages leave the channel checkpoint unchanged for retry.

To clean up catalog items added by older versions without a valid TMDB ID, the configured owner can run `/removeunknown` in a private bot chat. Review the preview and send `/removeunknown confirm` within 10 minutes; cleanup removes only the previewed items that are still unverified, plus their linked sources and references.

Channel records created by older versions of `/channels` are not automatically approved. Re-add each desired channel with `/addchannel` after deploying.

The Render free web service can sleep when idle. Because all processes now share it, the bot and indexer also stop while it sleeps; use an always-on service for continuous polling.

The API readiness endpoint is `/api/ready`; liveness is `/api/health`.

## MongoDB

Use MongoDB Atlas or an external MongoDB deployment. The API initializes required indexes at startup and performs no production migration outside the application package.

## Rollback

1. Stop or roll back the combined container revision.
2. Restore the previous Docker image and deployment configuration together.
3. Ensure only one process polls each Telegram bot token and MTProto session.
4. Restore MongoDB from a known backup only if schema/data rollback is required.
