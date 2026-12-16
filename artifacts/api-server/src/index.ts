import app from "./app";
import { logger } from "./lib/logger";
import { initializeMongoDatabase, disconnectMongo, getMongoHealth } from "@workspace/db/mongo";

const rawPort = process.env["PORT"];
if (!process.env["MONGO_URI"]) {
  throw new Error("MONGO_URI environment variable is required.");
}

const sourceTimeout = Number(process.env["SOURCE_CHECK_TIMEOUT_MS"] || 10000);
if (!Number.isSafeInteger(sourceTimeout) || sourceTimeout < 100 || sourceTimeout > 120000) {
  throw new Error("Invalid SOURCE_CHECK_TIMEOUT_MS value.");
}
if (process.env["ENABLE_TELEGRAM_STREAMING"] === "true" && !process.env["MEDIA_STREAM_SECRET"]) {
  throw new Error("MEDIA_STREAM_SECRET is required when ENABLE_TELEGRAM_STREAMING=true.");
}

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

async function start() {
  try {
    await initializeMongoDatabase();
    logger.info("MongoDB initialized");
  } catch (error) {
    logger.fatal({ err: error instanceof Error ? error.message : String(error) }, "MongoDB initialization failed");
    process.exit(1);
  }

  app.listen(port, (err) => {
    if (err) {
      logger.error({ err }, "Error listening on port");
      void disconnectMongo();
      process.exit(1);
    }
    logger.info({ port }, "Server listening");
  });
}

async function shutdown(signal: string) {
  logger.info({ signal }, "Graceful shutdown started");
  await disconnectMongo();
  process.exit(0);
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

void getMongoHealth();
void start();
