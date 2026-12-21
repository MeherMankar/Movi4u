# Koyeb deployment

Deploy one Docker web service from this repository. The container starts the web API and Telegram bot; the historical userbot indexer is optional. No service-role flags or separate bot/indexer services are needed.

1. Set the HTTP port to `8080` and configure `/api/health` as the health check.
2. Configure MongoDB, the Telegram bot token, owner ID, API owner login, and bypass provider key. Telegram API ID/hash and a userbot session are optional; they are only needed for history backfills and as a streaming fallback.
3. Configure generated production secrets for API sessions, playback, and bot callbacks.
4. Use only one combined service for each Telegram bot token and MTProto session. Stop older bot/indexer services before deploying this version.
5. Use an always-on instance if the bot (and optional indexer) must poll continuously.

Add the bot as an administrator in each source channel and approve it with `/addchannel`; new posts are indexed and can be streamed through the Bot API without a userbot session. Telegram's hosted Bot API can only download files up to 20 MB; larger files need a reachable local Bot API server (`TELEGRAM_BOT_API_BASE_URL`) or the optional userbot fallback. A local Bot API server itself needs an API ID/hash, but no userbot login is needed. The Bot API cannot backfill old channel history. If you enable the optional indexer, sign in through `/login`; it stores the userbot session for history scans. Ephemeral filesystems lose local backups on restart, so use persistent storage or sign in again. Do not commit or print the session in logs. `TELEGRAM_USERBOT_SESSION` remains available as an optional secret override.
