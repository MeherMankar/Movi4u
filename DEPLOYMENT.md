# Deployment

## Combined Docker service

The Docker image starts the API/web app and Telegram bot in one container. The optional userbot indexer starts only when `ENABLE_TELEGRAM_INDEXER=true` and both Telegram API credentials are configured. API credentials alone do not start it, so they can be used for bot-token MTProto streaming without a userbot session. No service-role or `RUN_*` variables are used. If any started process exits unexpectedly, the supervisor stops the others and exits so the host can restart the container.

The combined service requires:

- `MONGO_URI` and `MONGO_DB_NAME` (defaults to `movi4u` in the Render Blueprint)
- `TELEGRAM_BOT_TOKEN` and `OWNER_ID`
- `AUTH_OWNER_EMAIL` and `AUTH_OWNER_PASSWORD_HASH`
- `BYPASS_API_KEY` for bot URL ingestion
- Production signing secrets; Render generates these in the Blueprint

Render also supplies the API port and public URL. Its shared environment groups avoid entering MongoDB, bypass, and TMDB credentials separately for each process.

Add the bot as an administrator in each source channel and approve it with `/addchannel`. It indexes new posts through the Bot API without a userbot. Files up to the hosted Bot API's 20 MB limit stream with only the bot token and saved file ID. For larger files, configure `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` to enable bot-token MTProto streaming; it uses the existing bot account and does not need `/login` or a userbot session. Alternatively, use a reachable local Bot API server (`TELEGRAM_BOT_API_BASE_URL`), which requires API ID/hash on that server. Older source records can use bot-token MTProto if the bot can access their channel. The Bot API cannot read channel history, so historical `/scan` and `/sync` backfills still require API ID/hash, `ENABLE_TELEGRAM_INDEXER=true`, and a `/login` session. Keep `TELEGRAM_SESSION_ENCRYPTION_KEY` (or `AUTH_SESSION_SECRET`) unchanged while a userbot session is stored. Use `/account` and `/logout` to manage that optional account. Only one userbot account is supported at a time. Run only one combined deployment for a Telegram bot token. Stop any previous separate bot/indexer services before deploying this configuration, or Telegram polling can conflict.

The bot processes new posts only in channels explicitly approved with `/addchannel` (or added by the owner through the API). `/channels` lists approved channels; use `/removechannel` to remove one. When the optional userbot indexer is active, it also backfills/syncs approved history every 15 minutes by default. Set `INDEXER_AUTO_SCAN_INTERVAL_MS` to change the interval in milliseconds.

For private-chat uploads, set `UPLOAD_CHANNEL_ID` to a private channel where the bot is an administrator and approve it with `/addchannel`. Only the configured bot owner can submit uploads; the bot copies each supported video into that channel and indexes it in the shared catalog. The previous `TELEGRAM_PRIVATE_UPLOAD_CHANNEL_ID` name is still accepted as a fallback.

Users can search indexed titles in a private bot chat and request **Send in Telegram** to forward a source post from an active approved channel. **Stream** creates a short-lived signed link through the Movi4u API and relays bytes through the hosting service.

For approved channel posts, the bot extracts external HTTP(S) links and sends them to `/api/bot/ingest`; successful bypass results are saved to the catalog. `BOT_INGEST_KEY` must be available to the API and bot processes (the Render Blueprint generates it). Unsupported links are skipped. Optional userbot backfills retry temporary ingest/API failures on the next sync.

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
