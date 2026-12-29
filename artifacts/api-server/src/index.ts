import app from "./app";
import { logger } from "./lib/logger";
import { initializeMongoDatabase, disconnectMongo } from "@workspace/db/mongo";
import { bootstrapOwner } from "./lib/auth";
import { validateProductionConfig } from "./lib/config";
import { releaseTelegramUserbotLease } from "./lib/telegramStream";
import type { Server } from "node:http";

const rawPort = process.env["PORT"] || "8080";
validateProductionConfig();

const sourceTimeout = Number(process.env["SOURCE_CHECK_TIMEOUT_MS"] || 10000);
if (!Number.isSafeInteger(sourceTimeout) || sourceTimeout < 100 || sourceTimeout > 120000) {
  throw new Error("Invalid SOURCE_CHECK_TIMEOUT_MS value.");
}
if (process.env["ENABLE_TELEGRAM_STREAMING"] === "true" && !process.env["MEDIA_STREAM_SECRET"]) {
  throw new Error("MEDIA_STREAM_SECRET is required when ENABLE_TELEGRAM_STREAMING=true.");
}
if (process.env.NODE_ENV === "production") {
  if (!process.env.AUTH_SESSION_SECRET || process.env.AUTH_SESSION_SECRET.length < 32) {
    throw new Error("AUTH_SESSION_SECRET must contain at least 32 characters in production.");
  }
  if (!process.env.AUTH_OWNER_EMAIL || !process.env.AUTH_OWNER_PASSWORD_HASH) {
    throw new Error("AUTH_OWNER_EMAIL and AUTH_OWNER_PASSWORD_HASH are required in production.");
  }
  if (!process.env.MEDIA_STREAM_SECRET || process.env.MEDIA_STREAM_SECRET.length < 32) {
    throw new Error("MEDIA_STREAM_SECRET must contain at least 32 characters in production.");
  }
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

async function start() {
  httpServer = app.listen(port, () => {
    logger.info({ port }, "Server listening");
  });
  httpServer.on("error", (error) => {
    logger.error({ err: error }, "Error listening on port");
    void disconnectMongo();
    process.exit(1);
  });

  try {
    logger.info("Initializing MongoDB");
    const mongoStartedAt = Date.now();
    await initializeMongoDatabase();
    logger.info({ durationMs: Date.now() - mongoStartedAt }, "MongoDB initialized");
    logger.info("Bootstrapping owner account");
    await bootstrapOwner();
    logger.info("Owner account ready");
  } catch (error) {
    logger.fatal({ err: error instanceof Error ? error.message : String(error) }, "MongoDB initialization failed");
    process.exit(1);
  }
}

let httpServer: Server | null = null;
let shuttingDown = false;

async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "Graceful shutdown started");
  if (httpServer) {
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => resolve(), 10000);
      httpServer?.close(() => {
        clearTimeout(timeout);
        resolve();
      });
    });
  }
  await releaseTelegramUserbotLease();
  await disconnectMongo();
  process.exit(0);
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

void start();
