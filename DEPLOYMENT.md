# Deployment

## Combined Docker service

The Docker image starts the API/web app, Telegram bot, and Telegram indexer in one container. No service-role or `RUN_*` variables are used. If any process exits unexpectedly, the supervisor stops the others and exits so the host can restart the container.

The combined service requires:

- `MONGO_URI` and `MONGO_DB_NAME` (defaults to `movi4u` in the Render Blueprint)
- `TELEGRAM_BOT_TOKEN`, `OWNER_ID`, `TELEGRAM_API_ID`, and `TELEGRAM_API_HASH`
- `AUTH_OWNER_EMAIL` and `AUTH_OWNER_PASSWORD_HASH`
- `BYPASS_API_KEY` for bot URL ingestion
- Production signing secrets; Render generates these in the Blueprint

Render also supplies the API port and public URL. Its shared environment groups avoid entering MongoDB, bypass, and TMDB credentials separately for each process.

Sign in to the user account through the bot's `/login` command; the indexer reads the session file the bot saves. On an ephemeral host, sign in again after a restart unless persistent storage is configured. Run only one combined deployment for a Telegram bot token. Stop any previous separate bot/indexer services before deploying this configuration, or Telegram polling can conflict.

The Render free web service can sleep when idle. Because all processes now share it, the bot and indexer also stop while it sleeps; use an always-on service for continuous polling.

The API readiness endpoint is `/api/ready`; liveness is `/api/health`.

## MongoDB

Use MongoDB Atlas or an external MongoDB deployment. The API initializes required indexes at startup and performs no production migration outside the application package.

## Rollback

1. Stop or roll back the combined container revision.
2. Restore the previous Docker image and deployment configuration together.
3. Ensure only one process polls each Telegram bot token and MTProto session.
4. Restore MongoDB from a known backup only if schema/data rollback is required.
