# Koyeb deployment

Deploy one Docker web service from this repository. The container starts the web API, Telegram bot, and indexer together; no service-role flags or separate bot/indexer services are needed.

1. Set the HTTP port to `8080` and configure `/api/health` as the health check.
2. Configure MongoDB, the Telegram bot token, owner ID, Telegram API ID/hash, API owner login, and bypass provider key.
3. Configure generated production secrets for API sessions, playback, and bot callbacks.
4. Use only one combined service for each Telegram bot token and MTProto session. Stop older bot/indexer services before deploying this version.
5. Use an always-on instance if the bot and indexer must poll continuously.

Sign in through the bot's `/login` command; it saves the userbot session for the indexer. Ephemeral filesystems lose this session on restart, so use persistent storage or sign in again. Do not commit or print the session in logs. `TELEGRAM_USERBOT_SESSION` remains available as an optional secret override.
