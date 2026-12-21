# Koyeb deployment

Deploy one Docker web service from this repository. The container starts the web API and Telegram bot; the historical userbot indexer is optional. No service-role flags or separate bot/indexer services are needed.

1. Set the HTTP port to `8080` and configure `/api/health` as the health check.
2. Configure MongoDB, the Telegram bot token, owner ID, API owner login, and bypass provider key. Telegram API ID/hash are optional for Bot API-sized files, and enable bot-token MTProto streaming for larger files without a userbot session. To run history backfills, also set `ENABLE_TELEGRAM_INDEXER=true` and sign in as the userbot.
3. Configure generated production secrets for API sessions, playback, and bot callbacks.
4. Use only one combined service for each Telegram bot token and MTProto session. Stop older bot/indexer services before deploying this version.
5. Use an always-on instance if the bot (and optional indexer) must poll continuously.

Add the bot as an administrator in each source channel and approve it with `/addchannel`; new posts are indexed and can be streamed through the Bot API without a userbot session. Telegram's hosted Bot API can only download files up to 20 MB; configure `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` to use bot-token MTProto for larger files without `/login`, or use a reachable local Bot API server (`TELEGRAM_BOT_API_BASE_URL`). A local Bot API server itself needs an API ID/hash. The Bot API cannot backfill old channel history. To enable the optional indexer, set `ENABLE_TELEGRAM_INDEXER=true` and sign in through `/login`; it stores the userbot session for history scans. Ephemeral filesystems lose local backups on restart, so use persistent storage or sign in again. Do not commit or print the session in logs. `TELEGRAM_USERBOT_SESSION` remains available as an optional secret override.
