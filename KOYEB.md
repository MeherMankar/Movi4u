# Koyeb deployment

Build and deploy this repository with the existing Dockerfile.

1. Create a Koyeb app and Docker deployment from `D:\Projects\Mov4u` or the GitHub repository.
2. Set the instance port to `8080`.
3. Configure an external MongoDB database and set `MONGO_URI` plus an explicit, isolated `MONGO_DB_NAME`; staging must never use a production database name.
4. Set `NODE_ENV=production`, `PORT=8080`, `PUBLIC_APP_URL`, `API_BASE_URL`, `TMDB_API_KEY`, and `PLAYER_URL`.
5. Set `MEDIA_STREAM_SECRET` and Telegram secrets only on the dedicated streaming instance.
6. Set `ENABLE_TELEGRAM_BOT=false`, `ENABLE_TELEGRAM_INDEXER=false`, and `ENABLE_TELEGRAM_STREAMING=false` on general web/API instances.
7. Use one dedicated instance only for Telegram bot/indexer polling. Never enable bot or indexer polling on multiple Koyeb services.
8. Configure a health check for `/api/health`.
9. Configure a low-memory limit and `MAX_CONCURRENT_STREAMS=4`.
10. For Telegram indexing, deploy one dedicated indexer service with `RUN_API=false`, `RUN_BOT=false`, `RUN_INDEXER=true`, and the authorized MTProto session. Do not run multiple competing indexers for the same session.

Koyeb does not provide a persistent media volume requirement for the target architecture. The application stores no complete movie files. Telegram MTProto credentials must use secrets; do not place session strings in source control.
