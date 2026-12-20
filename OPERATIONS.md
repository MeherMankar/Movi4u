# Operations

## Startup

The container supervisor starts the API and Telegram bot. It starts the optional userbot indexer only when `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` are configured. No role-selection environment variable is used. If any started child exits unexpectedly, the supervisor gracefully stops the others and exits nonzero so the hosting platform can restart the container.

## Health

- `/api/health`: process liveness
- `/api/ready`: MongoDB readiness

## Graceful shutdown

Docker and hosting platforms send `SIGTERM`. The supervisor forwards it to all started services and waits up to 15 seconds for graceful shutdown before forcing termination. The indexer releases active job leases when stopping.

## Indexing recovery

The Bot API bot indexes new posts from approved channels where it is an administrator. The optional userbot indexer backfills channel history; stale MongoDB leases are recovered as queued jobs and it resumes from its persisted checkpoint. A lease owner can only update a job while its lease token remains valid.

## Backups

Back up MongoDB regularly. Test restores in a separate database. Never use production data for destructive tests.

## Logs

Logs are structured Pino logs for the API and console logs for bot/indexer workers. Secrets and Telegram sessions must not be written to logs.
