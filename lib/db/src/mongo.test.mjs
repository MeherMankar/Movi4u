import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import {
  connectMongo,
  disconnectMongo,
  initializeMongoDatabase,
  getEncryptedUserbotSession,
  saveEncryptedUserbotSession,
  deleteEncryptedUserbotSession,
  isDuplicateKeyError,
  createMediaItem,
  deleteMediaItem,
  countUnverifiedMediaItems,
  getUnverifiedMediaItems,
  deleteUnverifiedMediaItems,
  getMediaItemByTmdbId,
  upsertMediaItem,
  getIndexedMedia,
  createMediaSource,
  findDuplicateMediaSource,
  getMediaSourcesByMediaId,
  registerChannel,
  getAllChannels,
  createTelegramMedia,
  getMediaItemById,
  upsertTelegramMedia,
  upsertMediaPartGroup,
  findByTelegramMessage,
  completeIndexingJob,
  savePlaybackProgress,
  getPlaybackHistory,
  createIndexingJob,
  claimNextIndexingJob,
  heartbeatIndexingJob,
  recoverStaleIndexingJobs,
  cancelIndexingJob,
  createTelegramSearchSession,
  getTelegramSearchSession,
  deleteTelegramSearchSession,
  setUserSuspended,
  revokeUserAuthSessions,
  getOwnerDashboardOverview,
  upsertUser,
  consumeTelegramCallbackNonce,
  createPlaybackFailure,
  getPlaybackFailures,
  getOwnerWorkerObservability,
  createOnDemandJob,
  getOnDemandJob,
} from "./mongo.mjs";

let liveMongoAvailable = false;
let testDatabase;
let testDatabaseName;

before(async () => {
  const uri = process.env.MONGO_TEST_URI || process.env.MONGO_URI;
  if (!uri) return;
  const configuredDatabaseName = process.env.MONGO_DB_NAME;
  const candidateDatabaseName = process.env.MONGO_TEST_DB_NAME || `movi4u_test_${process.pid}_${Date.now()}`;
  if (candidateDatabaseName === configuredDatabaseName) {
    throw new Error("MONGO_TEST_DB_NAME must not match MONGO_DB_NAME.");
  }
  testDatabaseName = candidateDatabaseName;
  process.env.MONGO_URI = uri;
  process.env.MONGO_DB_NAME = testDatabaseName;
  const { db } = await connectMongo();
  testDatabase = db;
  await testDatabase.dropDatabase();
  await initializeMongoDatabase();
  liveMongoAvailable = true;
});

after(async () => {
  try {
    if (testDatabase && testDatabaseName) {
      const { db } = await connectMongo({
        uri: process.env.MONGO_URI,
        dbName: testDatabaseName,
      });
      testDatabase = db;
      await testDatabase.dropDatabase();
      const remainingCollections = await testDatabase.listCollections({}, { nameOnly: true }).toArray();
      assert.equal(remainingCollections.length, 0, "MongoDB test database should be empty after cleanup");
    }
  } finally {
    await disconnectMongo();
  }
});

test("connects once and exposes a Mongo database", { skip: false }, async (t) => {
  if (!liveMongoAvailable) { t.skip("MongoDB URI is not configured"); return; }
  const first = await connectMongo();
  const second = await connectMongo();
  assert.equal(first.client, second.client);
  assert.equal(first.db.databaseName, testDatabaseName);
});

test("claims only one active on-demand job for each TMDB media item", async (t) => {
  if (!liveMongoAvailable) { t.skip("MongoDB URI is not configured"); return; }
  const tmdbId = 900000 + Math.floor(Math.random() * 100000);
  const firstJobId = `job-${process.pid}-${Date.now()}-a`;
  const secondJobId = `job-${process.pid}-${Date.now()}-b`;

  const first = await createOnDemandJob({
    jobId: firstJobId,
    tmdbId,
    mediaType: "movie",
    title: "Duplicate on-demand test",
  });
  const second = await createOnDemandJob({
    jobId: secondJobId,
    tmdbId,
    mediaType: "movie",
    title: "Duplicate on-demand test",
  });

  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.job.jobId, firstJobId);
  assert.equal((await getOnDemandJob(second.job.jobId)).jobId, firstJobId);
});

test("persists an encrypted Telegram userbot session", async (t) => {
  if (!liveMongoAvailable) { t.skip("MongoDB URI is not configured"); return; }
  await saveEncryptedUserbotSession("test-encrypted-session");
  assert.equal(await getEncryptedUserbotSession(), "test-encrypted-session");
  assert.equal(await deleteEncryptedUserbotSession(), true);
  assert.equal(await getEncryptedUserbotSession(), "");
});

test("creates and upserts TMDB media without duplicates", async (t) => {
  if (!liveMongoAvailable) { t.skip("MongoDB URI is not configured"); return; }
  const item = await createMediaItem({
    tmdbId: 550,
    mediaType: "movie",
    title: "Fight Club",
    releaseYear: 1999,
    posterPath: null,
    metadata: {},
  });
  assert.ok(item.id);
  await assert.rejects(
    () => createMediaItem({
      tmdbId: 550,
      mediaType: "movie",
      title: "Fight Club duplicate",
      metadata: {},
    }),
    (error) => isDuplicateKeyError(error),
  );
  const updated = await upsertMediaItem({
    tmdbId: 550,
    mediaType: "movie",
    title: "Fight Club",
    releaseYear: 1999,
    posterPath: "/poster.jpg",
    metadata: { cached: true },
  });
  assert.equal(updated.posterPath, "/poster.jpg");
  assert.equal((await getMediaItemByTmdbId(550, "movie")).title, "Fight Club");
});

test("lists and removes unverified media without touching verified items", async (t) => {
  if (!liveMongoAvailable) { t.skip("MongoDB URI is not configured"); return; }
  const item = await createMediaItem({
    mediaType: "movie",
    title: "Unknown cleanup test",
    releaseYear: 2020,
    metadata: { telegramChatId: "-100123", telegramMessageId: 9876 },
  });
  const source = await createMediaSource({
    mediaId: item.id,
    provider: "telegram",
    sourceType: "telegram_document",
    sourceReference: "telegram:channel:-100123:9876",
  });
  await createTelegramMedia({
    sourceId: source.id,
    telegramChatId: "-100123",
    telegramMessageId: 9876,
    fileReference: "telegram:channel:-100123:9876",
  });
  const verifiedItem = await createMediaItem({
    tmdbId: 999997,
    mediaType: "movie",
    title: "Verified cleanup test",
    metadata: {},
  });

  assert.ok((await getUnverifiedMediaItems()).some((candidate) => candidate.id === item.id));
  assert.ok((await countUnverifiedMediaItems()) >= 1);
  assert.equal(await deleteUnverifiedMediaItems([item.id, verifiedItem.id]), 1);
  assert.ok(!(await getUnverifiedMediaItems()).some((candidate) => candidate.id === item.id));
  assert.equal((await getMediaSourcesByMediaId(item.id)).length, 0);
  assert.equal(await findByTelegramMessage("-100123", 9876), null);
  assert.equal((await getMediaItemByTmdbId(999997, "movie")).id, verifiedItem.id);
});

test("deleting a media item removes its CDN sources and linked file references only", async (t) => {
  if (!liveMongoAvailable) { t.skip("MongoDB URI is not configured"); return; }
  const suffix = `${process.pid}-${Date.now()}`;
  const item = await createMediaItem({
    mediaType: "movie",
    title: `Deletion cleanup test ${suffix}`,
    releaseYear: 2024,
    metadata: {},
  });
  const unrelatedItem = await createMediaItem({
    mediaType: "movie",
    title: `Unrelated deletion test ${suffix}`,
    releaseYear: 2024,
    metadata: {},
  });
  const source = await createMediaSource({
    mediaId: item.id,
    provider: "direct",
    sourceType: "direct_https",
    sourceReference: `https://cdn.example/${suffix}/primary.m3u8`,
    originUrl: `https://provider.example/${suffix}/primary`,
  });
  await createMediaSource({
    mediaId: item.id,
    provider: "direct",
    sourceType: "direct_https",
    sourceReference: `https://cdn.example/${suffix}/backup.m3u8`,
    originUrl: `https://provider.example/${suffix}/backup`,
  });
  await createTelegramMedia({
    sourceId: source.id,
    telegramChatId: "-100123",
    telegramMessageId: 54321,
    fileReference: `telegram:channel:-100123:${suffix}`,
  });
  const groupedTelegramMedia = await createTelegramMedia({
    sourceId: null,
    telegramChatId: "-100123",
    telegramMessageId: 54322,
    fileReference: `telegram:channel:-100123:${suffix}-part`,
  });
  await upsertMediaPartGroup({
    mediaTitleKey: item.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " "),
    mediaType: "movie",
    releaseYear: item.releaseYear,
    telegramMediaIds: [groupedTelegramMedia.id],
  });
  await testDatabase.collection("playbackFailures").insertOne({
    mediaId: "legacy-missing-media-id",
    sourceId: source.id,
    category: "streaming",
  });
  const unrelatedSource = await createMediaSource({
    mediaId: unrelatedItem.id,
    provider: "direct",
    sourceType: "direct_https",
    sourceReference: `https://cdn.example/${suffix}/unrelated.m3u8`,
  });

  assert.equal(await deleteMediaItem(item.id), true);
  assert.equal(await getMediaItemById(item.id), null);
  assert.ok(await getMediaItemById(unrelatedItem.id));
  assert.equal((await getMediaSourcesByMediaId(item.id)).length, 0);
  assert.equal((await getMediaSourcesByMediaId(unrelatedItem.id))[0].id, unrelatedSource.id);
  assert.equal(await findByTelegramMessage("-100123", 54321), null);
  assert.equal(await findByTelegramMessage("-100123", 54322), null);
  assert.equal(
    await testDatabase.collection("playbackFailures").countDocuments({ sourceId: source.id }),
    0,
  );
  assert.equal(
    await testDatabase.collection("mediaPartGroups").countDocuments({
      telegramMediaIds: groupedTelegramMedia.id,
    }),
    0,
  );
});

test("creates sources and looks them up by media", async (t) => {
  if (!liveMongoAvailable) { t.skip("MongoDB URI is not configured"); return; }
  const item = await getMediaItemByTmdbId(550, "movie");
  const source = await createMediaSource({
    mediaId: item.id,
    provider: "telegram",
    sourceType: "telegram_document",
    sourceReference: "telegram:channel:-100123:42",
    status: "available",
    supportsRange: true,
    fileSize: Math.round(3.89 * 1024 ** 3),
    quality: "1440p",
    resolution: "1440p",
    container: "mkv",
    originalFilename: "Por.Thozil.2023.1440p.SONY.WEB-DL.Tamil.mkv",
  });
  assert.ok(source.id);
  assert.equal(source.fileSize, Math.round(3.89 * 1024 ** 3));
  assert.equal(source.quality, "1440p");
  assert.equal(source.resolution, "1440p");
  assert.equal(source.container, "mkv");
  assert.equal(source.originalFilename, "Por.Thozil.2023.1440p.SONY.WEB-DL.Tamil.mkv");
  const duplicate = await findDuplicateMediaSource({
    mediaId: item.id,
    provider: "telegram",
    quality: "1440P",
    language: null,
    fileSize: Math.round(3.89 * 1024 ** 3),
    originalFilename: "Por.Thozil.1440p.WEB-DL.mkv",
  });
  assert.equal(duplicate.id, source.id);
  assert.equal(await findDuplicateMediaSource({
    mediaId: item.id,
    provider: "telegram",
    quality: "1440p",
    fileSize: Math.round(3.89 * 1024 ** 3) + 1,
  }), null);
  const sources = await getMediaSourcesByMediaId(item.id);
  assert.equal(sources.length, 1);
});

test("indexed search filters Telegram files by season, episode, and metadata tag", async (t) => {
  if (!liveMongoAvailable) { t.skip("MongoDB URI is not configured"); return; }
  const tmdbId = 900_000_000 + Math.floor(Math.random() * 90_000_000);
  const suffix = `${process.pid}-${Date.now()}`;
  const title = `Indexed Filter Fixture ${suffix}`;
  const chatId = "-1009876543210";
  const messageId = Number(String(Date.now()).slice(-8));
  const sourceReference = `telegram:channel:${chatId}:${messageId}`;
  const mediaItem = await upsertMediaItem({
    tmdbId,
    mediaType: "tv",
    title,
    releaseYear: 2026,
    metadata: { category: "series", tags: ["x265", "hindi"] },
  });
  const mediaSource = await createMediaSource({
    mediaId: String(mediaItem.id),
    provider: "telegram",
    sourceType: "telegram",
    sourceReference,
    isActive: true,
    isAvailable: true,
    quality: "1080p",
    language: "hindi",
    tags: ["1080p", "hindi", "x265", "web-dl"],
  });
  await upsertTelegramMedia({
    sourceId: String(mediaSource.id),
    telegramChatId: chatId,
    telegramMessageId: messageId,
    fileReference: sourceReference,
    season: 2,
    episode: 4,
  });

  const matchingResults = await getIndexedMedia({
    query: title,
    type: "tv",
    quality: "1080p",
    language: "hindi",
    season: "2",
    episode: "4",
    tag: "X265",
  });
  assert.equal(matchingResults.results.some((item) => item.id === mediaItem.id), true);

  const nonMatchingResults = await getIndexedMedia({
    query: title,
    type: "tv",
    season: "2",
    episode: "5",
  });
  assert.equal(nonMatchingResults.results.some((item) => item.id === mediaItem.id), false);
});

test("preserves and quality-sorts multiple sources for one media item", async (t) => {
  if (!liveMongoAvailable) { t.skip("MongoDB URI is not configured"); return; }
  const item = await getMediaItemByTmdbId(550, "movie");
  await createMediaSource({
    mediaId: item.id,
    provider: "direct",
    sourceType: "direct_https",
    sourceReference: "https://example.com/ramayan-720p.mp4",
    quality: "720p",
    isActive: true,
    isAvailable: true,
  });
  await createMediaSource({
    mediaId: item.id,
    provider: "direct",
    sourceType: "direct_https",
    sourceReference: "https://example.com/ramayan-1080p.mp4",
    quality: "1080p",
    isActive: true,
    isAvailable: true,
  });
  const sources = await getMediaSourcesByMediaId(item.id);
  assert.ok(sources.some((source) => source.quality === "720p"));
  assert.ok(sources.some((source) => source.quality === "1080p"));
  const qualities = sources.map((source) => source.quality).filter(Boolean);
  assert.ok(qualities.indexOf("1080p") < qualities.indexOf("720p"));
});

test("registers channels and rejects duplicate Telegram messages", async (t) => {
  if (!liveMongoAvailable) { t.skip("MongoDB URI is not configured"); return; }
  await registerChannel({
    telegramChatId: "-100123",
    title: "Test Channel",
    channelType: "channel",
    indexingEnabled: true,
  });
  assert.equal((await getAllChannels()).length, 1);

  await createTelegramMedia({
    sourceId: null,
    telegramChatId: "-100123",
    telegramMessageId: 42,
    fileReference: "telegram:channel:-100123:42",
  });
  await assert.rejects(
    () => createTelegramMedia({
      sourceId: null,
      telegramChatId: "-100123",
      telegramMessageId: 42,
      fileReference: "telegram:channel:-100123:42",
    }),
    (error) => isDuplicateKeyError(error),
  );
  assert.ok(await findByTelegramMessage("-100123", 42));
});

test("tracks indexing job lifecycle", async (t) => {
  if (!liveMongoAvailable) { t.skip("MongoDB URI is not configured"); return; }
  const channel = (await getAllChannels())[0];
  const job = await createIndexingJob({
    channelId: channel.id,
    status: "running",
  });
  assert.ok(job.id);
  const completed = await completeIndexingJob(job.id, 42);
  assert.equal(completed.status, "completed");
  assert.equal(completed.lastProcessedMessageId, 42);
});

test("upserts playback history", async (t) => {
  if (!liveMongoAvailable) { t.skip("MongoDB URI is not configured"); return; }
  const item = await getMediaItemByTmdbId(550, "movie");
  await savePlaybackProgress({
    userId: "owner",
    mediaId: item.id,
    episodeId: "",
    playbackPosition: 12,
    duration: 100,
  });
  await savePlaybackProgress({
    userId: "owner",
    mediaId: item.id,
    episodeId: "",
    playbackPosition: 45,
    duration: 100,
  });
  const history = await getPlaybackHistory("owner", item.id);
  assert.equal(history.playbackPosition, 45);
  assert.equal(history.duration, 100);
});

test("rejects invalid playback progress values", async (t) => {
  if (!liveMongoAvailable) { t.skip("MongoDB URI is not configured"); return; }
  await assert.rejects(() => savePlaybackProgress({
    userId: "owner",
    mediaId: "media-1",
    playbackPosition: -1,
    duration: 100,
  }), /Invalid playback progress/);
  await assert.rejects(() => savePlaybackProgress({
    userId: "owner",
    mediaId: "media-1",
    playbackPosition: 101,
    duration: 100,
  }), /Invalid playback progress/);
});

test("claims jobs with leases and prevents duplicate workers", async (t) => {
  if (!liveMongoAvailable) { t.skip("MongoDB URI is not configured"); return; }
  const channel = (await getAllChannels())[0];
  const job = await createIndexingJob({
    channelId: channel.id,
    status: "queued",
  });
  const claimed = await claimNextIndexingJob("worker-a", "lease-a", 60000);
  assert.ok(claimed);
  assert.equal(claimed.status, "running");
  assert.equal(claimed.id, job.id);
  const heartbeat = await heartbeatIndexingJob(job.id, "lease-a", { totalProcessedMessages: 10 });
  assert.equal(heartbeat.totalProcessedMessages, 10);
  assert.equal(await claimNextIndexingJob("worker-b", "lease-b", 60000), null);
  await cancelIndexingJob(job.id);
});

test("persists Telegram search sessions and deletes them", async (t) => {
  if (!liveMongoAvailable) { t.skip("MongoDB URI is not configured"); return; }
  const sessionId = `test-${Date.now()}`;
  await createTelegramSearchSession({
    sessionId,
    chatId: "-100123",
    userId: "42",
    query: "Avengers",
    filters: { type: "movie" },
    expiresAt: new Date(Date.now() + 60000),
  });
  const session = await getTelegramSearchSession(sessionId);
  assert.equal(session.chatId, "-100123");
  assert.equal(session.query, "Avengers");
  assert.equal(await deleteTelegramSearchSession(sessionId), true);
  assert.equal(await getTelegramSearchSession(sessionId), null);
});

test("suspends users, revokes sessions, and exposes dashboard overview", async (t) => {
  if (!liveMongoAvailable) { t.skip("MongoDB URI is not configured"); return; }
  const user = await upsertUser({ email: "dashboard-owner-test@example.com", passwordHash: "$2a$10$test", role: "user" });
  const suspended = await setUserSuspended(user.id, true, { reason: "test" });
  assert.equal(suspended.status, "suspended");
  assert.equal(await revokeUserAuthSessions(user.id), 0);
  const overview = await getOwnerDashboardOverview();
  assert.equal(typeof overview.totalUsers, "number");
  assert.equal(typeof overview.indexedMedia, "number");
});

test("persists and filters playback failures", async (t) => {
  if (!liveMongoAvailable) { t.skip("MongoDB URI is not configured"); return; }
  await createPlaybackFailure({ mediaId: "media-1", sourceId: "source-1", category: "streaming", safeMessage: "stream validation failed", correlationId: "corr-1" });
  const result = await getPlaybackFailures({ mediaId: "media-1", category: "streaming", page: 1, limit: 20 });
  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0].safeMessage, "stream validation failed");
  assert.equal(result.summary[0].category, "streaming");
});

test("callback nonce consumption is atomic and replay-safe", async (t) => {
  if (!liveMongoAvailable) { t.skip("MongoDB URI is not configured"); return; }
  const nonce = `callback-${Date.now()}`;
  assert.equal(await consumeTelegramCallbackNonce(nonce), true);
  assert.equal(await consumeTelegramCallbackNonce(nonce), false);
});

test("reports worker heartbeat as stale or unknown", async (t) => {
  if (!liveMongoAvailable) { t.skip("MongoDB URI is not configured"); return; }
  await createIndexingJob({
    channelId: "test-channel",
    status: "running",
    workerId: "stale-worker",
    lastHeartbeatAt: new Date(Date.now() - 600000),
  });
  const status = await getOwnerWorkerObservability(1);
  assert.ok(Array.isArray(status.workers));
  assert.equal(status.workers.find((worker) => worker.workerId === "stale-worker")?.status, "stale");
  assert.ok(status.observedAt);
});

test("reports connection failure for an unavailable database", async () => {
  await disconnectMongo();
  await assert.rejects(
    () => connectMongo({
      uri: "mongodb://127.0.0.1:1",
      dbName: "unavailable",
      serverSelectionTimeoutMS: 200,
      connectTimeoutMS: 200,
    }),
  );
});
