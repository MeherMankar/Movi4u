# Operations

## Startup

The container starts enabled process roles according to `RUN_API`, `RUN_BOT`, and `RUN_INDEXER`.

## Health

- `/api/health`: process liveness
- `/api/ready`: MongoDB readiness

## Graceful shutdown

Docker and hosting platforms send `SIGTERM`. `start.sh` propagates it to API, bot and indexer children. Workers release/stop when their child processes receive shutdown signals.

## Indexing recovery

Stale MongoDB leases are recovered as queued jobs. The indexer resumes from its persisted checkpoint. A lease owner can only update a job while its lease token remains valid.

## Backups

Back up MongoDB regularly. Test restores in a separate database. Never use production data for destructive tests.

## Logs

Logs are structured Pino logs for the API and console logs for bot/indexer workers. Secrets and Telegram sessions must not be written to logs.
