import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions/index.js";
import { videoExtensionFor } from "./importSupport.mjs";
import { extractDdlProviderUrls, ingestChannelLink } from "./channelLinks.mjs";
import { parseFileName, semanticKey } from "./fileParser.mjs";
import { findTmdbApproval, TmdbLookupError } from "./tmdbApproval.mjs";
import { isCamOrTheaterPrint } from "./sourceMetadata.mjs";
import { createAutoScanJob, getAutoScanCandidates } from "./indexingScheduler.mjs";
import {
  connectUserbotClient,
  createLazyUserbotClient,
  loadUserbotSession,
} from "./userbotSession.mjs";
import { waitForTelegramSessionStartup } from "@workspace/db/telegramSessionStartup";
import {
  initializeMongoDatabase,
  disconnectMongo,
  recoverStaleIndexingJobs,
  claimNextIndexingJob,
  heartbeatIndexingJob,
  updateIndexingProgress,
  completeIndexingJob,
  failIndexingJob,
  releaseIndexingJob,
  getChannelById,
  upsertTelegramMedia,
  findByTelegramMessage,
  setChannelIndexingStatus,
  updateChannelCheckpoint,
  upsertMediaItem,
  createMediaSource,
  findMediaSourceByReference,
  updateMediaSource,
  isDuplicateKeyError,
  createIndexingJob,
  getAllChannels,
  getIndexingJobs,
  getEncryptedUserbotSession,
  saveEncryptedUserbotSession,
  renewTelegramUserbotSessionLease,
  releaseTelegramUserbotSessionLease,
  waitForTelegramUserbotSessionLease,
} from "@workspace/db/mongo";

const apiId = Number(process.env.TELEGRAM_API_ID);
const apiHash = process.env.TELEGRAM_API_HASH || "";
const configuredSession = process.env.TELEGRAM_USERBOT_SESSION || "";
const pollInterval = Number(process.env.INDEXER_POLL_INTERVAL_MS || 5000);
const autoScanIntervalMs = Number(process.env.INDEXER_AUTO_SCAN_INTERVAL_MS || 15 * 60 * 1000);
const tmdbApiKey = process.env.TMDB_API_KEY || "";
const apiBaseUrl = (
  process.env.API_BASE_URL ||
  `http://127.0.0.1:${process.env.PORT || 8080}/api`
).replace(/\/+$/, "");
const botIngestKey = process.env.BOT_INGEST_KEY || "";
const leaseTtlMs = Number(process.env.INDEXER_LEASE_TTL_MS || 60000);
const heartbeatMs = Number(process.env.INDEXER_HEARTBEAT_INTERVAL_MS || 15000);
const workerId = process.env.INDEXER_WORKER_ID || `indexer-${randomUUID()}`;
const telegramUserbotLeaseOwner = `indexer-${workerId}`;
let telegramUserbotLeaseRenewInterval;
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const storageDir = process.env.MOVIE_STORAGE_DIR
  ? path.resolve(projectRoot, process.env.MOVIE_STORAGE_DIR)
  : path.join(projectRoot, "data", "movies");
const userbotSessionFile = path.join(storageDir, "telegram-userbot.session");
const userbotSessionPersistence = {
  load: getEncryptedUserbotSession,
  save: saveEncryptedUserbotSession,
  waitForStartup: waitForTelegramSessionStartup,
};

if (!Number.isSafeInteger(apiId) || apiId <= 0 || !apiHash) {
  throw new Error("TELEGRAM_API_ID and TELEGRAM_API_HASH are required for the indexer.");
}
if (!process.env.MONGO_URI) throw new Error("MONGO_URI is required for the indexer.");
if (!Number.isSafeInteger(autoScanIntervalMs) || autoScanIntervalMs < 1000) {
  throw new Error("INDEXER_AUTO_SCAN_INTERVAL_MS must be an integer of at least 1000.");
}

let stopping = false;
let activeJobLease = null;
let client = null;
let waitingForUserbotSessionLogged = false;

async function acquireTelegramUserbotLease() {
  await waitForTelegramUserbotSessionLease(telegramUserbotLeaseOwner, 45_000, 500);
  telegramUserbotLeaseRenewInterval = setInterval(() => {
    void renewTelegramUserbotSessionLease(telegramUserbotLeaseOwner, 30_000).catch(() => {});
  }, 20_000);
  telegramUserbotLeaseRenewInterval.unref?.();
}

async function releaseTelegramUserbotLease() {
  if (telegramUserbotLeaseRenewInterval) {
    clearInterval(telegramUserbotLeaseRenewInterval);
    telegramUserbotLeaseRenewInterval = undefined;
  }
  await releaseTelegramUserbotSessionLease(telegramUserbotLeaseOwner).catch(() => {});
}

const getUserbotClient = createLazyUserbotClient(async () => {
  try {
    await acquireTelegramUserbotLease();
    const session = await loadUserbotSession(
      configuredSession,
      userbotSessionFile,
      userbotSessionPersistence,
    );
    if (!session) {
      await releaseTelegramUserbotLease();
      if (!waitingForUserbotSessionLogged) {
        console.log("[indexer] waiting for owner to sign in with /login");
        waitingForUserbotSessionLogged = true;
      }
      return null;
    }

    client = await connectUserbotClient(
      () => new TelegramClient(new StringSession(session), apiId, apiHash, {
        connectionRetries: 5,
        retryDelay: 1000,
      }),
      {
        maxRetries: 5,
        shouldStop: () => stopping,
        onRetry: ({ retries, delayMs }) => {
          console.warn(
            `[indexer] Telegram rejected a duplicate session during startup; retrying in ${Math.round(delayMs / 1000)}s (${retries}/5)`,
          );
        },
      },
    );
    if (client) waitingForUserbotSessionLogged = false;
    return client;
  } catch (error) {
    await releaseTelegramUserbotLease();
    throw error;
  }
});

async function queueAutomaticScans() {
  const [channels, jobs] = await Promise.all([getAllChannels(), getIndexingJobs(500)]);
  const candidates = getAutoScanCandidates(channels, jobs);
  for (const channel of candidates) {
    await createIndexingJob(createAutoScanJob(channel));
  }
  if (candidates.length) {
    console.log(`[indexer] queued automatic sync for ${candidates.length} approved channel(s)`);
  }
}

async function scanJob(job) {
  const leaseToken = String(job.leaseToken);
  activeJobLease = { jobId: String(job.id), leaseToken };
  const channel = await getChannelById(String(job.channelId));
  if (!channel) throw new Error("Indexing channel no longer exists.");
  const chatId = String(channel.telegramChannelId || channel.telegramChatId);
  if (!/^[-]?\d+$/.test(chatId)) throw new Error("Invalid Telegram channel identifier.");
  if (channel.enabled !== true || channel.indexingEnabled === false) {
    console.log(`[indexer] skipped unapproved or disabled channel ${chatId}`);
    await completeIndexingJob(String(job.id), job.lastProcessedMessageId ?? null);
    await releaseIndexingJob(String(job.id), leaseToken, "completed");
    activeJobLease = null;
    return;
  }

  await setChannelIndexingStatus(String(channel.id), "running");
  const entity = await client.getEntity(chatId);
  let checkpoint = Number(job.lastProcessedMessageId || job.currentMessageId || 0);
  let processed = 0;
  let discovered = 0;
  let duplicates = 0;
  let failed = 0;
  let retryableLinkFailures = 0;
  let retryableTmdbFailures = 0;
  const isSync = job.jobType === "sync";
  const limit = Math.max(1, Math.min(100, Number(process.env.INDEXER_BATCH_SIZE || 100)));
  const messages = await client.getMessages(entity, {
    limit,
    ...(isSync && checkpoint > 0 ? { minId: checkpoint } : {}),
  });

  const heartbeatTimer = setInterval(() => {
    heartbeatIndexingJob(String(job.id), leaseToken, {}).catch(() => {});
  }, heartbeatMs);

  try {
    for (const message of messages) {
      if (stopping) break;
      processed++;
      const messageId = Number(message.id);
      if (messageId > checkpoint) checkpoint = messageId;

      const document = message?.media?.document;
      const filenameAttribute = document?.attributes?.find(
        (attribute) => attribute.className === "DocumentAttributeFilename",
      );
      const hasBlockedReleaseTag = isCamOrTheaterPrint(
        message.message,
        filenameAttribute?.fileName,
      );
      if (hasBlockedReleaseTag) {
        console.log(`[indexer] skipped cam/theatrical-print release in ${chatId}:${messageId}`);
      } else {
        for (const url of extractDdlProviderUrls(message)) {
          try {
            const result = await ingestChannelLink(url, {
              apiBaseUrl,
              botIngestKey,
              titleHint: message.message || "",
            });
            if (result.skipped) {
              console.warn(`[indexer] skipped unapproved link in ${chatId}:${messageId}: ${result.reason}`);
            } else {
              discovered++;
              console.log(
                `[indexer] sent channel link from ${chatId}:${messageId} to bypass (${result.bypassService}; ${result.title})`,
              );
            }
          } catch (error) {
            failed++;
            retryableLinkFailures++;
            console.error(
              `[indexer] link ingest failed for ${chatId}:${messageId}: ${error?.message || "Unknown error"}`,
            );
          }
        }
      }

      const extension = videoExtensionFor(document);
      if (!document || !extension || hasBlockedReleaseTag) continue;

      try {
        if (await findByTelegramMessage(chatId, messageId)) duplicates++;
        const videoAttribute = document.attributes?.find(
          (attribute) => attribute.className === "DocumentAttributeVideo",
        );
        const parsed = parseFileName(filenameAttribute?.fileName || message.message || "", {
          channelNames: [channel.title, channel.username, entity.title, entity.username],
        });
        const approval = await findTmdbApproval(parsed.title, {
          year: parsed.releaseYear,
          isSeries: parsed.season != null || parsed.episode != null,
          apiKey: tmdbApiKey,
        });
        if (!approval) {
          console.log(`[indexer] skipped unverified Telegram title in ${chatId}:${messageId}`);
          continue;
        }

        const title =
          approval.hit.title ||
          approval.hit.name ||
          approval.hit.original_title ||
          approval.hit.original_name;
        const releaseYear = Number(
          String(approval.hit.release_date || approval.hit.first_air_date || "").slice(0, 4),
        ) || parsed.releaseYear || undefined;
        const tags = [parsed.quality, parsed.language, parsed.codec, parsed.source].filter(Boolean);
        const posterPath = approval.hit.poster_path
          ? `https://image.tmdb.org/t/p/w500${approval.hit.poster_path}`
          : null;
        const mediaItem = await upsertMediaItem({
          tmdbId: approval.hit.id,
          mediaType: approval.type,
          title,
          releaseYear,
          posterPath,
          metadata: {
            overview: approval.hit.overview || "",
            voteAverage: approval.hit.vote_average ?? null,
            genreIds: approval.hit.genre_ids ?? [],
            telegramChatId: chatId,
            telegramMessageId: messageId,
            sourceType: "telegram_document",
            category: parsed.category,
            tags,
          },
        });
        await upsertTelegramMedia({
          sourceId: null,
          telegramChatId: chatId,
          telegramMessageId: messageId,
          fileReference: `telegram:channel:${chatId}:${messageId}`,
          fileUniqueId: document.id ? String(document.id) : null,
          fileSize: Number(document.size) || null,
          mimeType: String(document.mimeType || "").toLowerCase() || null,
          originalFilename: filenameAttribute?.fileName || null,
          cleanTitle: parsed.title,
          quality: parsed.quality,
          language: parsed.language,
          season: parsed.season,
          episode: parsed.episode,
          part: parsed.part,
          semanticKey: semanticKey(parsed),
          duration: videoAttribute?.duration ?? null,
          width: videoAttribute?.w ?? null,
          height: videoAttribute?.h ?? null,
          caption: typeof message.message === "string" ? message.message.slice(0, 5000) : null,
          messageDate: message.date ? new Date(message.date * 1000) : null,
          sourceType: "telegram_document",
          container: extension,
        });
        const sourceReference = `telegram:channel:${chatId}:${messageId}`;
        let mediaSource = await findMediaSourceByReference("telegram", sourceReference);
        if (!mediaSource && mediaItem?.id) {
          try {
            mediaSource = await createMediaSource({
              mediaId: String(mediaItem.id),
              provider: "telegram",
              sourceType: "telegram",
              sourceReference,
              label: title,
              resolution: null,
              tags,
              releaseType: parsed.releaseType,
              container: extension,
              quality: parsed.quality,
              language: parsed.language,
              mimeType: String(document.mimeType || "").toLowerCase() || null,
              fileSize: Number(document.size) || null,
              isActive: true,
              isAvailable: true,
              status: "available",
              supportsRange: true,
              expiresAt: null,
            });
          } catch (error) {
            if (!isDuplicateKeyError(error)) throw error;
            mediaSource = await findMediaSourceByReference("telegram", sourceReference);
          }
        } else if (mediaSource?.id && mediaItem?.id) {
          mediaSource = await updateMediaSource(String(mediaSource.id), {
            mediaId: String(mediaItem.id),
            label: title,
            quality: parsed.quality,
            language: parsed.language,
            tags,
            releaseType: parsed.releaseType,
            container: extension,
          });
        }
        if (mediaSource?.id) {
          await upsertTelegramMedia({
            sourceId: String(mediaSource.id),
            telegramChatId: chatId,
            telegramMessageId: messageId,
            fileReference: sourceReference,
            fileUniqueId: document.id ? String(document.id) : null,
            fileSize: Number(document.size) || null,
            mimeType: String(document.mimeType || "").toLowerCase() || null,
          });
        }
        discovered++;
      } catch (error) {
        failed++;
        if (error instanceof TmdbLookupError) {
          retryableTmdbFailures++;
          console.error(`[indexer] TMDB verification failed for ${chatId}:${messageId}: ${error.message}`);
          break;
        }
      }

      if (processed % 10 === 0) {
        await updateIndexingProgress(String(job.id), leaseToken, {
          currentMessageId: messageId,
          lastProcessedMessageId: checkpoint,
          totalProcessedMessages: processed,
          discoveredMediaCount: discovered,
          duplicateCount: duplicates,
          failedCount: failed,
        });
      }
    }

    if (stopping) {
      await releaseIndexingJob(String(job.id), leaseToken, "queued").catch(() => {});
      activeJobLease = null;
      await setChannelIndexingStatus(String(channel.id), "stopped").catch(() => {});
      return;
    }

    if (retryableLinkFailures + retryableTmdbFailures > 0) {
      await updateIndexingProgress(String(job.id), leaseToken, {
        currentMessageId: checkpoint,
        lastProcessedMessageId: checkpoint,
        totalProcessedMessages: processed,
        discoveredMediaCount: discovered,
        duplicateCount: duplicates,
        failedCount: failed,
      });
      throw new Error(
        `${retryableLinkFailures} channel link(s) and ${retryableTmdbFailures} media title(s) could not be verified; the channel checkpoint was not advanced.`,
      );
    }

    await updateIndexingProgress(String(job.id), leaseToken, {
      currentMessageId: checkpoint,
      lastProcessedMessageId: checkpoint,
      totalProcessedMessages: processed,
      discoveredMediaCount: discovered,
      duplicateCount: duplicates,
      failedCount: failed,
    });
    await updateChannelCheckpoint(String(channel.id), checkpoint);
    await setChannelIndexingStatus(String(channel.id), "completed");
    await completeIndexingJob(String(job.id), checkpoint);
    await releaseIndexingJob(String(job.id), leaseToken, "completed");
  } finally {
    clearInterval(heartbeatTimer);
    activeJobLease = null;
  }
}

async function main() {
  await initializeMongoDatabase();
  await recoverStaleIndexingJobs();
  let nextAutoScanAt = 0;
  while (!stopping) {
    await recoverStaleIndexingJobs();
    if (Date.now() >= nextAutoScanAt) {
      nextAutoScanAt = Date.now() + autoScanIntervalMs;
      try {
        await queueAutomaticScans();
      } catch (error) {
        console.error("[indexer] automatic scan scheduling failed:", error);
      }
    }
    const job = await claimNextIndexingJob(workerId, randomUUID(), leaseTtlMs);
    if (!job) {
      await new Promise((resolve) => setTimeout(resolve, pollInterval));
      continue;
    }
    const jobId = String(job.id);
    const leaseToken = String(job.leaseToken);
    activeJobLease = { jobId, leaseToken };
    let connectionHeartbeatTimer;
    try {
      if (!client) {
        connectionHeartbeatTimer = setInterval(() => {
          heartbeatIndexingJob(jobId, leaseToken, {})
            .then((renewedJob) => {
              if (!renewedJob) console.warn("[indexer] lost the job lease while connecting to Telegram");
            })
            .catch((error) => {
              console.warn("[indexer] job lease heartbeat failed while connecting to Telegram:", error?.message || error);
            });
        }, heartbeatMs);
        connectionHeartbeatTimer.unref?.();
        const connectedClient = await getUserbotClient();
        clearInterval(connectionHeartbeatTimer);
        connectionHeartbeatTimer = undefined;
        if (!connectedClient) {
          await releaseIndexingJob(jobId, leaseToken, "queued");
          activeJobLease = null;
          await new Promise((resolve) => setTimeout(resolve, pollInterval));
          continue;
        }
        console.log(`[indexer] ${workerId} connected`);
      }
      await scanJob(job);
    } catch (error) {
      clearInterval(connectionHeartbeatTimer);
      const message = error instanceof Error ? error.message : "Unknown indexing error";
      await failIndexingJob(jobId, message).catch(() => {});
      await releaseIndexingJob(jobId, leaseToken, "failed").catch(() => {});
      const channel = await getChannelById(String(job.channelId)).catch(() => null);
      if (channel) await setChannelIndexingStatus(String(channel.id), "failed", message).catch(() => {});
      activeJobLease = null;
      await new Promise((resolve) => setTimeout(resolve, pollInterval));
    }
  }
}

async function shutdown(signal) {
  stopping = true;
  if (activeJobLease) {
    await releaseIndexingJob(activeJobLease.jobId, activeJobLease.leaseToken, "queued").catch(() => {});
  }
  await client?.disconnect().catch(() => {});
  await releaseTelegramUserbotLease();
  await disconnectMongo();
  console.log(`[indexer] ${signal} shutdown`);
  process.exit(0);
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

main().catch(async (error) => {
  console.error("[indexer] fatal:", error instanceof Error ? error.message : String(error));
  await disconnectMongo();
  process.exit(1);
});
