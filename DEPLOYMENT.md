# Deployment

## API and frontend service

Use the Dockerfile for API/frontend deployments.

Required variables:

- `NODE_ENV=production`
- `PORT=8080` for containers, or the platform port
- `MONGO_URI`
- `MONGO_DB_NAME=movi4u`
- `PUBLIC_APP_URL`
- `MEDIA_STREAM_SECRET`
- `AUTH_SESSION_SECRET`
- `AUTH_OWNER_EMAIL`
- `AUTH_OWNER_PASSWORD_HASH`

Required roles:

```env
RUN_API=true
RUN_BOT=false
RUN_INDEXER=false
```

The API readiness endpoint is `/api/ready`; liveness is `/api/health`.

## Telegram bot worker

Deploy one dedicated worker with:

```env
RUN_API=false
RUN_BOT=true
RUN_INDEXER=false
TELEGRAM_BOT_TOKEN=
MONGO_URI=
MONGO_DB_NAME=movi4u
```

Do not run multiple bot workers for the same Telegram bot token.

## Telegram indexer worker

Deploy one dedicated worker with:

```env
RUN_API=false
RUN_BOT=false
RUN_INDEXER=true
TELEGRAM_API_ID=
TELEGRAM_API_HASH=
TELEGRAM_USERBOT_SESSION=
MONGO_URI=
MONGO_DB_NAME=movi4u
```

Do not start multiple indexers with the same MTProto session. MongoDB leases reduce duplicate job claims, but lease coordination is not a transactional guarantee.

## MongoDB

Use MongoDB Atlas or an external MongoDB deployment. The API initializes required indexes at startup and performs no production migration outside the application package.

## Rollback

1. Stop traffic or scale the previous container revision.
2. Restore the previous Docker image.
3. Restore MongoDB from a known backup only if schema/data rollback is required.
4. Restart the API first, then workers.
