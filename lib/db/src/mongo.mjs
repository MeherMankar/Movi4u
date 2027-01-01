import { MongoClient, ObjectId } from "mongodb";
import { normalizeSearchText, titleSearchScore } from "./searchScoring.mjs";
import { matchesEquivalentSource } from "./sourceDedup.mjs";
import { waitForTelegramSessionStartup } from "./telegramSessionStartup.mjs";

let client = null;
let database = null;
let connectionPromise = null;

function normalizeId(value) {
  if (!value) return value;
  if (value instanceof ObjectId) return value.toHexString();
  return String(value);
}

function normalizeDocument(document) {
  if (!document) return null;
  return { ...document, id: normalizeId(document._id), _id: undefined };
}

export function isDuplicateKeyError(error) {
  return Boolean(error && (error.code === 11000 || error.code === 11001));
}

export async function connectMongo(options = {}) {
  const uri = options.uri || process.env.MONGO_URI;
  if (!uri) throw new Error("MONGO_URI must be set.");
  const deploymentEnvironment = options.deploymentEnvironment || process.env.DEPLOYMENT_ENV || (process.env.NODE_ENV === "production" ? "production" : "development");
  if (!["development", "staging", "production", "test"].includes(deploymentEnvironment)) {
    throw new Error("Invalid deployment environment.");
  }
  if (client && database) return { client, db: database };
  if (connectionPromise) return connectionPromise;

  client = new MongoClient(uri, {
    serverSelectionTimeoutMS: options.serverSelectionTimeoutMS || 10000,
    connectTimeoutMS: options.connectTimeoutMS || 10000,
    maxPoolSize: options.maxPoolSize || 20,
    minPoolSize: options.minPoolSize || 0,
    retryWrites: options.retryWrites !== false,
  });
  const dbName = options.dbName || process.env.MONGO_DB_NAME || "movi4u";
  connectionPromise = client.connect()
    .then(() => {
      database = client.db(dbName);
      return { client, db: database };
    })
    .catch((error) => {
      client = null;
      database = null;
      throw error;
    })
    .finally(() => {
      connectionPromise = null;
    });
  return connectionPromise;
}

export async function getMongoDb() {
  return (await connectMongo()).db;
}

export async function initializeMongoDatabase(options = {}) {
  const { db } = await connectMongo(options);
  await Promise.all([
    db.collection("mediaItems").createIndex(
      { tmdbId: 1, mediaType: 1 },
      { name: "media_items_tmdb_media_unique", unique: true, partialFilterExpression: { tmdbId: { $type: "int" } } },
    ),
    db.collection("mediaItems").createIndex({ title: 1 }, { name: "media_items_title" }),
    db.collection("mediaSources").createIndex(
      { provider: 1, sourceReference: 1 },
      { name: "media_sources_provider_reference_unique", unique: true },
    ),
    db.collection("mediaSources").createIndex({ mediaId: 1 }, { name: "media_sources_media" }),
    db.collection("mediaSources").createIndex({ tags: 1 }, { name: "media_sources_tags" }),
    db.collection("mediaSources").createIndex(
      { status: 1, expiresAt: 1 },
      { name: "media_sources_status_expiry" },
    ),
    db.collection("telegramChannels").createIndex(
      { telegramChatId: 1 },
      { name: "telegram_channels_chat_unique", unique: true },
    ),
    db.collection("telegramMedia").createIndex(
      { telegramChatId: 1, telegramMessageId: 1 },
      { name: "telegram_media_message_unique", unique: true },
    ),
    db.collection("telegramMedia").createIndex({ sourceId: 1 }, { name: "telegram_media_source" }),
    db.collection("telegramMedia").createIndex(
      { fileUniqueId: 1 },
      { name: "telegram_media_file_unique", unique: true, sparse: true },
    ),
    db.collection("telegramMedia").createIndex(
      { semanticKey: 1 },
      { name: "telegram_media_semantic_unique", unique: true, sparse: true },
    ),
    db.collection("telegramMedia").createIndex(
      { season: 1 },
      { name: "telegram_media_season" },
    ),
    db.collection("telegramMedia").createIndex(
      { episode: 1 },
      { name: "telegram_media_episode" },
    ),
    db.collection("indexingJobs").createIndex(
      { channelId: 1, status: 1 },
      { name: "indexing_jobs_channel_status" },
    ),
    db.collection("indexingJobs").createIndex(
      { status: 1, startedAt: -1 },
      { name: "indexing_jobs_active" },
    ),
    db.collection("indexingJobs").createIndex(
      { channelId: 1, createdAt: -1 },
      { name: "indexing_jobs_channel_history" },
    ),
    db.collection("telegramGroupSettings").createIndex(
      { chatId: 1 },
      { name: "telegram_group_settings_chat_unique", unique: true },
    ),
    db.collection("telegramSubscriptionSettings").createIndex(
      { scope: 1 },
      { name: "telegram_subscription_settings_scope_unique", unique: true },
    ),
    db.collection("mediaPartGroups").createIndex(
      { mediaTitleKey: 1, mediaType: 1, releaseYear: 1 },
      { name: "media_part_groups_identity_unique", unique: true },
    ),
    db.collection("mediaPartGroups").createIndex(
      { updatedAt: -1 },
      { name: "media_part_groups_updated" },
    ),
    db.collection("telegramSearchSessions").createIndex(
      { expiresAt: 1 },
      { name: "telegram_search_sessions_ttl", expireAfterSeconds: 0 },
    ),
    db.collection("telegramSearchSessions").createIndex(
      { chatId: 1, userId: 1, expiresAt: -1 },
      { name: "telegram_search_sessions_context" },
    ),
    db.collection("telegramCallbackConsumptions").createIndex(
      { nonce: 1 },
      { name: "telegram_callback_consumptions_nonce_unique", unique: true },
    ),
    db.collection("telegramCallbackConsumptions").createIndex(
      { expiresAt: 1 },
      { name: "telegram_callback_consumptions_ttl", expireAfterSeconds: 0 },
    ),
    db.collection("playbackHistory").createIndex(
      { userId: 1, mediaId: 1, episodeId: 1 },
      { name: "playback_history_user_media_episode_unique", unique: true },
    ),
    db.collection("playbackHistory").createIndex(
      { userId: 1, updatedAt: -1 },
      { name: "playback_history_user_updated" },
    ),
    db.collection("watchlists").createIndex(
      { userId: 1, mediaId: 1 },
      { name: "watchlists_user_media_unique", unique: true },
    ),
    db.collection("watchlists").createIndex(
      { userId: 1, updatedAt: -1 },
      { name: "watchlists_user_updated" },
    ),
    db.collection("users").createIndex(
      { email: 1 },
      { name: "users_email_unique", unique: true },
    ),
    db.collection("adminAuditLogs").createIndex(
      { createdAt: -1 },
      { name: "admin_audit_logs_created" },
    ),
    db.collection("adminAuditLogs").createIndex(
      { actorId: 1, createdAt: -1 },
      { name: "admin_audit_logs_actor" },
    ),
    db.collection("playbackFailures").createIndex(
      { createdAt: -1 },
      { name: "playback_failures_created" },
    ),
    db.collection("playbackFailures").createIndex(
      { mediaId: 1, createdAt: -1 },
      { name: "playback_failures_media" },
    ),
    db.collection("playbackFailures").createIndex(
      { category: 1, createdAt: -1 },
      { name: "playback_failures_category" },
    ),
    db.collection("authSessions").createIndex(
      { tokenHash: 1 },
      { name: "auth_sessions_token_unique", unique: true },
    ),
    db.collection("authSessions").createIndex(
      { expiresAt: 1 },
      { name: "auth_sessions_expiry", expireAfterSeconds: 0 },
    ),
    db.collection("playbackSessions").createIndex(
      { tokenHash: 1 },
      { name: "playback_sessions_token_unique", unique: true },
    ),
    db.collection("playbackSessions").createIndex(
      { expiresAt: 1 },
      { name: "playback_sessions_expiry", expireAfterSeconds: 0 },
    ),
    db.collection("onDemandJobs").createIndex(
      { jobId: 1 },
      { name: "on_demand_jobs_id", unique: true },
    ),
    db.collection("onDemandJobs").createIndex(
      { expiresAt: 1 },
      { name: "on_demand_jobs_expiry", expireAfterSeconds: 0 },
    ),
    db.collection("onDemandJobs").createIndex(
      { tmdbId: 1, mediaType: 1 },
      { name: "on_demand_active_media_unique", unique: true, partialFilterExpression: { status: "searching" } },
    ),
  ]);
  return db;
}

export async function getMongoHealth() {
  try {
    if (!client || !database) return { connected: false };
    await database.command({ ping: 1 });
    return { connected: true };
  } catch {
    return { connected: false };
  }
}

export async function disconnectMongo() {
  if (client) await client.close();
  client = null;
  database = null;
  connectionPromise = null;
}

export async function getEncryptedUserbotSession() {
  await waitForTelegramSessionStartup();
  const db = await getMongoDb();
  const record = await db.collection("telegramUserbotSessions").findOne({ _id: "primary" });
  return typeof record?.encryptedSession === "string" ? record.encryptedSession : "";
}

export async function saveEncryptedUserbotSession(encryptedSession) {
  if (!encryptedSession) throw new Error("Encrypted Telegram userbot session is required.");
  const db = await getMongoDb();
  await db.collection("telegramUserbotSessions").updateOne(
    { _id: "primary" },
    { $set: { encryptedSession, updatedAt: new Date() } },
    { upsert: true },
  );
}

export async function deleteEncryptedUserbotSession() {
  const db = await getMongoDb();
  return (await db.collection("telegramUserbotSessions").deleteOne({ _id: "primary" })).deletedCount === 1;
}

export async function acquireTelegramUserbotSessionLease(owner, ttlMs = 30_000) {
  const db = await getMongoDb();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + Math.max(5_000, ttlMs));
  const result = await db.collection("telegramUserbotSessions").findOneAndUpdate(
    {
      _id: "primary",
      $or: [
        { leaseOwner: String(owner) },
        { leaseExpiresAt: { $lte: now } },
        { leaseExpiresAt: null },
        { leaseExpiresAt: { $exists: false } },
      ],
    },
    {
      $set: {
        leaseOwner: String(owner),
        leaseExpiresAt: expiresAt,
        leaseUpdatedAt: now,
      },
    },
    { returnDocument: "after" },
  );
  if (result) return true;
  const insertResult = await db.collection("telegramUserbotSessions").updateOne(
    { _id: "primary" },
    {
      $setOnInsert: {
        leaseOwner: String(owner),
        leaseExpiresAt: expiresAt,
        leaseUpdatedAt: now,
      },
    },
    { upsert: true },
  );
  return insertResult.upsertedCount === 1;
}

export async function renewTelegramUserbotSessionLease(owner, ttlMs = 30_000) {
  const db = await getMongoDb();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + Math.max(5_000, ttlMs));
  const result = await db.collection("telegramUserbotSessions").updateOne(
    { _id: "primary", leaseOwner: String(owner) },
    { $set: { leaseExpiresAt: expiresAt, leaseUpdatedAt: now } },
  );
  return result.modifiedCount === 1 || result.matchedCount === 1;
}

export async function releaseTelegramUserbotSessionLease(owner) {
  const db = await getMongoDb();
  const result = await db.collection("telegramUserbotSessions").updateOne(
    { _id: "primary", leaseOwner: String(owner) },
    { $set: { leaseOwner: null, leaseExpiresAt: null, leaseUpdatedAt: new Date() } },
  );
  return result.modifiedCount === 1 || result.matchedCount === 1;
}

export async function waitForTelegramUserbotSessionLease(
  owner,
  timeoutMs = 45_000,
  intervalMs = 500,
) {
  const deadline = Date.now() + Math.max(5_000, timeoutMs);
  while (Date.now() < deadline) {
    if (await acquireTelegramUserbotSessionLease(owner)) return true;
    await new Promise((resolve) => setTimeout(resolve, Math.max(100, intervalMs)));
  }
  throw new Error("Timed out waiting for the Telegram userbot session lease.");
}

export async function createMediaItem(input) {
  const db = await getMongoDb();
  const now = new Date();
  const document = { ...input, createdAt: now, updatedAt: now };
  const result = await db.collection("mediaItems").insertOne(document);
  return normalizeDocument({ ...document, _id: result.insertedId });
}

export async function getMediaItemById(id) {
  const db = await getMongoDb();
  const filter = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { id: String(id) };
  return normalizeDocument(await db.collection("mediaItems").findOne(filter));
}

export async function getMediaItemByTmdbId(tmdbId, mediaType) {
  const db = await getMongoDb();
  return normalizeDocument(await db.collection("mediaItems").findOne({ tmdbId: Number(tmdbId), mediaType }));
}

export async function upsertMediaItem(input) {
  const db = await getMongoDb();
  const now = new Date();
  const filter = input.tmdbId
    ? { tmdbId: input.tmdbId, mediaType: input.mediaType }
    : { title: String(input.title), mediaType: input.mediaType };
  const result = await db.collection("mediaItems").findOneAndUpdate(
    filter,
    { $set: { ...input, updatedAt: now }, $setOnInsert: { createdAt: now } },
    { upsert: true, returnDocument: "after" },
  );
  return normalizeDocument(result);
}

export async function updateMediaItem(id, changes) {
  const db = await getMongoDb();
  const filter = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { id: String(id) };
  const result = await db.collection("mediaItems").findOneAndUpdate(
    filter,
    { $set: { ...changes, updatedAt: new Date() } },
    { returnDocument: "after" },
  );
  return normalizeDocument(result);
}

async function deleteMediaItemReferences(db, item, session = null) {
  const mediaId = String(item._id ?? item.id);
  const options = session ? { session } : {};
  const sources = await db.collection("mediaSources")
    .find({ mediaId }, options)
    .project({ _id: 1 })
    .toArray();
  const sourceIds = sources.map((source) => String(source._id ?? source.id));
  const telegramFilters = [];
  if (sourceIds.length) {
    telegramFilters.push({ sourceId: { $in: sourceIds } });
  }
  const telegramChatId = item.metadata?.telegramChatId;
  const telegramMessageId = Number(item.metadata?.telegramMessageId);
  if (telegramChatId && Number.isSafeInteger(telegramMessageId)) {
    telegramFilters.push({ telegramChatId: String(telegramChatId), telegramMessageId });
  }

  const associatedTelegramMedia = telegramFilters.length
    ? await db.collection("telegramMedia").find({ $or: telegramFilters }, options).project({ _id: 1, id: 1 }).toArray()
    : [];
  const associatedTelegramMediaIds = associatedTelegramMedia
    .map((record) => String(record._id ?? record.id))
    .filter(Boolean);
  const mediaTitleKey = String(item.title || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
  const groupFilters = [];
  if (mediaTitleKey) {
    groupFilters.push({
      mediaTitleKey,
      mediaType: item.mediaType === "tv" ? "tv" : "movie",
      releaseYear: item.releaseYear ? Number(item.releaseYear) : null,
    });
  }
  if (associatedTelegramMediaIds.length) {
    groupFilters.push({ telegramMediaIds: { $in: associatedTelegramMediaIds } });
  }

  const groupQuery = groupFilters.length ? { $or: groupFilters } : null;
  const groups = groupQuery
    ? await db.collection("mediaPartGroups").find(groupQuery, options).project({ telegramMediaIds: 1 }).toArray()
    : [];
  const groupedTelegramMediaIds = [...new Set(
    groups.flatMap((group) => (group.telegramMediaIds || []).map(String)),
  )];
  if (groupedTelegramMediaIds.length) {
    const groupedTelegramMediaObjectIds = groupedTelegramMediaIds.map((id) =>
      ObjectId.isValid(id) ? new ObjectId(id) : id,
    );
    telegramFilters.push(
      { _id: { $in: groupedTelegramMediaObjectIds } },
      { id: { $in: groupedTelegramMediaIds } },
    );
  }

  const mediaReferenceFilter = sourceIds.length
    ? { $or: [{ mediaId }, { sourceId: { $in: sourceIds } }] }
    : { mediaId };
  await Promise.all([
    db.collection("mediaSources").deleteMany({ mediaId }, options),
    telegramFilters.length
      ? db.collection("telegramMedia").deleteMany({ $or: telegramFilters }, options)
      : Promise.resolve(),
    groupQuery
      ? db.collection("mediaPartGroups").deleteMany(groupQuery, options)
      : Promise.resolve(),
    db.collection("playbackHistory").deleteMany({ mediaId }, options),
    db.collection("watchlists").deleteMany({ mediaId }, options),
    db.collection("playbackSessions").deleteMany(mediaReferenceFilter, options),
    db.collection("playbackFailures").deleteMany(mediaReferenceFilter, options),
    db.collection("playbackTelemetry").deleteMany(mediaReferenceFilter, options),
  ]);
}

async function runMediaDeletion(db, operation) {
  const client = db.client;
  if (!client?.withSession) {
    await operation(null);
    return;
  }
  await client.withSession(async (session) => {
    await session.withTransaction(async () => {
      await operation(session);
    });
  });
}

export async function deleteMediaItem(id) {
  const db = await getMongoDb();
  const filter = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { id: String(id) };
  let deleted = false;
  await runMediaDeletion(db, async (session) => {
    const options = session ? { session } : {};
    const item = await db.collection("mediaItems").findOne(filter, options);
    if (!item) return;

    await deleteMediaItemReferences(db, item, session);
    deleted = (await db.collection("mediaItems").deleteOne(filter, options)).deletedCount === 1;
  });
  return deleted;
}

export async function deleteAllMediaItems() {
  const db = await getMongoDb();
  let deletedCount = 0;
  await runMediaDeletion(db, async (session) => {
    const options = session ? { session } : {};
    const relatedCollections = [
      "mediaSources",
      "telegramMedia",
      "mediaPartGroups",
      "playbackHistory",
      "watchlists",
      "playbackSessions",
      "playbackFailures",
      "playbackTelemetry",
    ];
    await Promise.all(relatedCollections.map((name) => db.collection(name).deleteMany({}, options)));
    deletedCount = (await db.collection("mediaItems").deleteMany({}, options)).deletedCount;
  });
  return deletedCount;
}

export async function deleteUnverifiedMediaItems(ids = []) {
  const db = await getMongoDb();
  const uniqueIds = [...new Set(ids.map(String))].slice(0, 1000);
  let deletedCount = 0;

  for (const id of uniqueIds) {
    await runMediaDeletion(db, async (session) => {
      const options = session ? { session } : {};
      const filter = { $and: [mediaItemIdFilter(id), unverifiedMediaFilter] };
      const item = await db.collection("mediaItems").findOne(filter, options);
      if (!item) return;

      await deleteMediaItemReferences(db, item, session);
      const deletion = await db.collection("mediaItems").deleteOne(filter, options);
      if (deletion.deletedCount) deletedCount++;
    });
  }

  return deletedCount;
}

const unverifiedMediaFilter = {
  $or: [
    { tmdbId: { $not: { $type: "number" } } },
    { tmdbId: { $lte: 0 } },
  ],
};

function mediaItemIdFilter(id) {
  const value = String(id);
  return ObjectId.isValid(value) ? { _id: new ObjectId(value) } : { id: value };
}

export async function countUnverifiedMediaItems() {
  const db = await getMongoDb();
  return db.collection("mediaItems").countDocuments(unverifiedMediaFilter);
}

export async function getUnverifiedMediaItems(limit = 500) {
  const db = await getMongoDb();
  const boundedLimit = Math.max(1, Math.min(1000, Number(limit) || 500));
  const documents = await db.collection("mediaItems")
    .find(unverifiedMediaFilter)
    .sort({ updatedAt: -1 })
    .limit(boundedLimit)
    .project({ title: 1, mediaType: 1, releaseYear: 1, tmdbId: 1 })
    .toArray();
  return documents.map(normalizeDocument);
}


export async function createMediaSource(input) {
  const db = await getMongoDb();
  const now = new Date();
  const document = { ...input, createdAt: now, updatedAt: now };
  const result = await db.collection("mediaSources").insertOne(document);
  return normalizeDocument({ ...document, _id: result.insertedId });
}

export async function getMediaSourceById(id) {
  const db = await getMongoDb();
  const filter = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { id: String(id) };
  return normalizeDocument(await db.collection("mediaSources").findOne(filter));
}

export async function getMediaSourcesByMediaId(mediaId) {
  const db = await getMongoDb();
  const documents = await db.collection("mediaSources").find({ mediaId: String(mediaId) }).toArray();
  const qualityRank = { "2160p": 0, "4k": 0, "1080p": 1, "720p": 2, "480p": 3, "360p": 4 };
  documents.sort((a, b) => {
    const aQuality = String(a.quality || "").toLowerCase();
    const bQuality = String(b.quality || "").toLowerCase();
    const rankA = Object.prototype.hasOwnProperty.call(qualityRank, aQuality) ? qualityRank[aQuality] : 99;
    const rankB = Object.prototype.hasOwnProperty.call(qualityRank, bQuality) ? qualityRank[bQuality] : 99;
    if (rankA !== rankB) return rankA - rankB;
    return String(a.label || a.sourceReference || "").localeCompare(String(b.label || b.sourceReference || ""));
  });
  return documents.map(normalizeDocument);
}

function mediaSourceMatchesOriginHost(source, hostLabel) {
  for (const reference of [source.originUrl, source.sourceReference]) {
    if (typeof reference !== "string") continue;
    try {
      const labels = new URL(reference).hostname.toLowerCase().replace(/\.$/, "").split(".");
      if (labels.length >= 2 && labels[labels.length - 2] === hostLabel) return true;
    } catch {
      continue;
    }
  }
  return false;
}

export async function getMediaSourcesByOriginHost(hostLabel) {
  const normalizedHostLabel = String(hostLabel).trim().toLowerCase();
  if (!/^[a-z0-9-]+$/.test(normalizedHostLabel)) {
    throw new TypeError("A valid provider host label is required.");
  }
  const db = await getMongoDb();
  const documents = await db.collection("mediaSources").find({ provider: "direct" }).toArray();
  return documents
    .filter((source) => source.isActive !== false && mediaSourceMatchesOriginHost(source, normalizedHostLabel))
    .map(normalizeDocument);
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export async function advancedIndexedSearch({
  query = "", type = "", quality = "", language = "", year = "", season = "", episode = "",
  sourceType = "", releaseType = "", tag = "", page = 1, limit = 10,
} = {}) {
  const db = await getMongoDb();
  const cleanQuery = normalizeSearchText(query);
  const pageNumber = Math.max(1, Number(page) || 1);
  const pageLimit = Math.min(50, Math.max(1, Number(limit) || 10));
  const sourceFilter = { isActive: { $ne: false }, isAvailable: { $ne: false } };
  if (quality) {
    if (quality.toLowerCase() === "unknown") {
      sourceFilter.$or = [{ quality: null }, { quality: { $exists: false } }, { quality: "" }, { quality: /^unknown$/i }];
    } else if (quality.toLowerCase() === "2160p" || quality.toLowerCase() === "4k") {
      sourceFilter.quality = { $regex: "^(2160p|4k)$", $options: "i" };
    } else {
      sourceFilter.quality = { $regex: `^${escapeRegex(quality)}$`, $options: "i" };
    }
  }
  if (language) {
    if (language.toLowerCase() === "unknown" || language.toLowerCase() === "other") {
      sourceFilter.language = { $in: [null, "", "unknown", "other"] };
    } else {
      sourceFilter.language = { $regex: `^${escapeRegex(language)}$`, $options: "i" };
    }
  }
  if (sourceType) {
    if (sourceType.toLowerCase() === "direct") {
      sourceFilter.sourceType = /^direct(?:_|-)?/i;
    } else {
      sourceFilter.sourceType = sourceType;
    }
  }
  if (releaseType) sourceFilter.releaseType = releaseType;
  if (tag) sourceFilter.tags = { $regex: `^${escapeRegex(tag.trim())}$`, $options: "i" };
  if (season || episode) {
    const telegramMediaFilter = {};
    if (season) telegramMediaFilter.season = Number(season);
    if (episode) telegramMediaFilter.episode = Number(episode);
    const matchingTelegramMedia = await db.collection("telegramMedia")
      .find(telegramMediaFilter, { projection: { fileReference: 1 } })
      .limit(1000)
      .toArray();
    const sourceReferences = [...new Set(
      matchingTelegramMedia
        .map((item) => String(item.fileReference || ""))
        .filter(Boolean),
    )];
    if (!sourceReferences.length) {
      return { results: [], page: pageNumber, totalPages: 1, totalResults: 0 };
    }
    sourceFilter.sourceReference = { $in: sourceReferences };
  }

  const sources = await db.collection("mediaSources")
    .find(sourceFilter, { projection: { mediaId: 1 } })
    .sort({ createdAt: -1 })
    .limit(1000)
    .toArray();
  const mediaIds = [...new Set(sources.map((source) => String(source.mediaId)).filter(Boolean))]
    .map((id) => ObjectId.isValid(id) ? new ObjectId(id) : null).filter(Boolean);
  if (!mediaIds.length) return { results: [], page: pageNumber, totalPages: 1, totalResults: 0 };

  const itemFilter = { _id: { $in: mediaIds } };
  if (type === "movie" || type === "tv") itemFilter.mediaType = type;
  if (year) itemFilter.releaseYear = Number(year);
  const candidates = await db.collection("mediaItems").find(itemFilter).sort({ updatedAt: -1 }).limit(500).toArray();
  const sourceByMedia = new Map();
  for (const source of sources) {
    const key = String(source.mediaId);
    if (!sourceByMedia.has(key)) sourceByMedia.set(key, []);
    sourceByMedia.get(key).push(source);
  }

  const ranked = candidates.map((item) => {
    const normalized = normalizeDocument(item);
    return { item: normalized, score: cleanQuery ? titleSearchScore(cleanQuery, item) : 1,
      sourceCount: (sourceByMedia.get(String(normalized.id)) || []).length };
  }).filter(({ item, score }) => {
    if (!cleanQuery) return true;
    if (normalizeSearchText(item.title) === cleanQuery) return true;
    if (item.metadata?.alternateTitles?.some((title) => normalizeSearchText(title) === cleanQuery)) return true;
    return score >= (cleanQuery.length >= 4 ? 0.58 : 0.75);
  }).sort((a, b) => b.score - a.score || b.sourceCount - a.sourceCount ||
    String(a.item.title).localeCompare(String(b.item.title)))
    .map(({ item, score, sourceCount }) => ({ ...item, searchScore: Number(score.toFixed(3)), sourceCount }));

  const total = ranked.length;
  const start = (pageNumber - 1) * pageLimit;
  return { results: ranked.slice(start, start + pageLimit), page: pageNumber,
    totalPages: Math.max(1, Math.ceil(total / pageLimit)), totalResults: total };
}

export async function getIndexedMedia(options = {}) {
  return advancedIndexedSearch(options);
}

export async function suggestIndexedMedia(query, limit = 10) {
  const db = await getMongoDb();
  const clean = normalizeSearchText(query);
  if (clean.length < 2) return [];
  const sourceDocs = await db.collection("mediaSources").find({
    isActive: { $ne: false },
    isAvailable: { $ne: false },
  }).limit(1000).toArray();
  const mediaIds = [...new Set(sourceDocs.map((source) => String(source.mediaId)).filter(Boolean))]
    .map((id) => ObjectId.isValid(id) ? new ObjectId(id) : null).filter(Boolean);
  if (!mediaIds.length) return [];
  const items = await db.collection("mediaItems").find({ _id: { $in: mediaIds } })
    .project({ title: 1, releaseYear: 1, metadata: 1 }).limit(500).toArray();
  const suggestions = new Map();
  for (const item of items) {
    const titles = [item.title, ...(Array.isArray(item.metadata?.alternateTitles) ? item.metadata.alternateTitles : [])].filter(Boolean);
    for (const title of titles) {
      const normalizedTitle = normalizeSearchText(title);
      if (!normalizedTitle.includes(clean)) continue;
      suggestions.set(String(title), { title: String(title), releaseYear: item.releaseYear ?? null });
    }
  }
  return [...suggestions.values()].slice(0, Math.min(20, Math.max(1, Number(limit) || 10)));
}

function normalizedSearchText(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function searchSimilarity(query, title) {
  const a = normalizedSearchText(query);
  const b = normalizedSearchText(title);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (b.includes(a) || a.includes(b)) return 0.9;
  const aWords = new Set(a.split(" "));
  const bWords = new Set(b.split(" "));
  let overlap = 0;
  for (const word of aWords) if (bWords.has(word)) overlap++;
  return overlap / Math.max(aWords.size, bWords.size);
}

export async function searchIndexedMedia(query, limit = 10) {
  const db = await getMongoDb();
  const normalized = normalizedSearchText(query);
  if (!normalized) return [];
  const sourceDocs = await db.collection("mediaSources").find({
    isActive: { $ne: false },
    isAvailable: { $ne: false },
  }).toArray();
  const mediaIds = [...new Set(sourceDocs.map((source) => String(source.mediaId)).filter(Boolean))]
    .map((id) => ObjectId.isValid(id) ? new ObjectId(id) : null)
    .filter(Boolean);
  if (!mediaIds.length) return [];
  const candidates = await db.collection("mediaItems").find({
    _id: { $in: mediaIds },
    title: { $regex: normalized.split(" ")[0], $options: "i" },
  }).limit(200).toArray();
  return candidates
    .map((item) => ({
      item: normalizeDocument(item),
      score: searchSimilarity(normalized, item.title),
    }))
    .filter(({ score }) => score >= 0.45)
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, Math.min(50, Number(limit) || 10)))
    .map(({ item }) => item);
}

export async function findMediaSourceByReference(provider, sourceReference) {
  const db = await getMongoDb();
  return normalizeDocument(await db.collection("mediaSources").findOne({
    provider: String(provider),
    sourceReference: String(sourceReference),
  }));
}

export async function findDuplicateMediaSource(candidate) {
  const fileSize = Number(candidate.fileSize);
  if (!candidate.mediaId || !candidate.provider || !Number.isSafeInteger(fileSize) || fileSize <= 0) {
    return null;
  }

  const db = await getMongoDb();
  const sources = await db.collection("mediaSources").find({
    mediaId: String(candidate.mediaId),
    provider: String(candidate.provider),
  }).toArray();
  const duplicate = sources.find((source) => matchesEquivalentSource(source, candidate));
  return normalizeDocument(duplicate);
}

export async function updateMediaSource(id, changes) {
  const db = await getMongoDb();
  const filter = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { id: String(id) };
  const result = await db.collection("mediaSources").findOneAndUpdate(
    filter,
    { $set: { ...changes, updatedAt: new Date() } },
    { returnDocument: "after" },
  );
  return normalizeDocument(result);
}

export async function deleteMediaSource(id) {
  const db = await getMongoDb();
  const filter = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { id: String(id) };
  return (await db.collection("mediaSources").deleteOne(filter)).deletedCount === 1;
}

const CAM_OR_THEATER_PRINT_RE =
  /\b(?:cam[\s._-]*rip|hd[\s._-]*cam(?:[\s._-]*rip)?|hq[\s._-]*cam|hd[\s._-]*(?:ts|tc)|telesync|telecine|(?:dvd|bd|blu[\s._-]*ray|web)[\s._-]*scr(?:eener)?|screener|work[\s._-]*print|pdvd|pre[\s._-]*dvd(?:[\s._-]*rip)?|pre[\s._-]*release[\s._-]*print|theat(?:er|re)[\s._-]*(?:print|rip|release|recording)|theatrical[\s._-]*(?:print|rip|release)|cinema[\s._-]*(?:print|rip|recording)|dcp|line[\s._-]*audio)\b/i;
const AMBIGUOUS_PRINT_TAG_RE =
  /\b(?:cam|ts|tc|scr|wp)\b(?=[\s._-]*(?:2160p|1440p|1080p|720p|480p|360p|4k|hq|x265|x264|hevc|av1|h\.?265|h\.?264|mkv|mp4|avi|webm))|\b(?:19|20)\d{2}[\s._-]+\b(?:cam|ts|tc|scr|wp)\b|\bs\d{1,2}e\d{1,3}[\s._-]+\b(?:cam|ts|tc|scr|wp)\b/i;

function isCamOrTheaterPrintSource(source) {
  const text = [
    source.label,
    source.originalFilename,
    source.quality,
    source.sourceReference,
    source.originUrl,
  ].filter((value) => typeof value === "string").join(" ");
  return CAM_OR_THEATER_PRINT_RE.test(text) || AMBIGUOUS_PRINT_TAG_RE.test(text);
}

async function camOrTheaterPrintSources() {
  const db = await getMongoDb();
  const sources = await db.collection("mediaSources").find({}).toArray();
  return sources.filter(isCamOrTheaterPrintSource);
}

export async function countCamOrTheaterPrintSources() {
  return (await camOrTheaterPrintSources()).length;
}

export async function getCamOrTheaterPrintSources(limit = 20) {
  const sources = await camOrTheaterPrintSources();
  return sources
    .slice(0, Math.max(1, Math.min(100, Number(limit) || 20)))
    .map(normalizeDocument);
}

export async function deleteCamOrTheaterPrintSources(ids) {
  if (!Array.isArray(ids) || ids.length === 0) return 0;
  const db = await getMongoDb();
  const objectIds = ids.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
  if (!objectIds.length) return 0;
  return (await db.collection("mediaSources").deleteMany({ _id: { $in: objectIds } })).deletedCount;
}

export async function updateSourceHealth(id, health) {
  const changes = {
    status: health.status,
    supportsRange: Boolean(health.supportsRange),
    mimeType: health.mimeType ?? null,
    lastCheckedAt: new Date(),
    expiresAt: health.expiresAt ? new Date(health.expiresAt) : null,
  };
  if (health.supportsStreaming !== undefined) changes.supportsStreaming = health.supportsStreaming;
  return updateMediaSource(id, changes);
}

export async function findExpiredSources(now = new Date()) {
  const db = await getMongoDb();
  const documents = await db.collection("mediaSources").find({ expiresAt: { $lte: now } }).toArray();
  return documents.map(normalizeDocument);
}

export async function registerChannel(input) {
  const db = await getMongoDb();
  const now = new Date();
  const result = await db.collection("telegramChannels").findOneAndUpdate(
    { telegramChatId: String(input.telegramChatId) },
    { $set: { ...input, telegramChatId: String(input.telegramChatId) }, $setOnInsert: { createdAt: now } },
    { upsert: true, returnDocument: "after" },
  );
  return normalizeDocument(result);
}

export async function getChannelById(id) {
  const db = await getMongoDb();
  const filter = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { id: String(id) };
  return normalizeDocument(await db.collection("telegramChannels").findOne(filter));
}

export async function getAllChannels() {
  const db = await getMongoDb();
  return (await db.collection("telegramChannels").find({}).toArray()).map(normalizeDocument);
}

export async function updateChannel(id, changes) {
  const db = await getMongoDb();
  const filter = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { id: String(id) };
  const result = await db.collection("telegramChannels").findOneAndUpdate(
    filter,
    { $set: changes },
    { returnDocument: "after" },
  );
  return normalizeDocument(result);
}

export async function updateChannelCheckpoint(id, messageId) {
  return updateChannel(id, {
    lastProcessedMessageId: Number(messageId),
    lastSyncedAt: new Date(),
  });
}

export async function deleteChannel(id) {
  const db = await getMongoDb();
  const filter = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { id: String(id) };
  return (await db.collection("telegramChannels").deleteOne(filter)).deletedCount === 1;
}

export async function setChannelEnabled(id, enabled) {
  return updateChannel(id, {
    enabled: Boolean(enabled),
    indexingEnabled: Boolean(enabled),
    updatedAt: new Date(),
  });
}

export async function setChannelIndexingStatus(id, status, errorMessage = null) {
  return updateChannel(id, {
    indexingStatus: String(status),
    lastAttemptAt: new Date(),
    lastError: errorMessage ? String(errorMessage).slice(0, 2000) : null,
  });
}

export async function createTelegramMedia(input) {
  const db = await getMongoDb();
  const document = { ...input, createdAt: new Date() };
  const result = await db.collection("telegramMedia").insertOne(document);
  return normalizeDocument({ ...document, _id: result.insertedId });
}

export async function upsertTelegramMedia(input) {
  const db = await getMongoDb();
  const now = new Date();
  const filter = input.fileUniqueId
    ? { fileUniqueId: String(input.fileUniqueId) }
    : {
        telegramChatId: String(input.telegramChatId),
        telegramMessageId: Number(input.telegramMessageId),
      };
  const result = await db.collection("telegramMedia").findOneAndUpdate(
    filter,
    {
      $set: {
        ...input,
        updatedAt: now,
      },
      $setOnInsert: { createdAt: now },
    },
    { upsert: true, returnDocument: "after" },
  );
  return normalizeDocument(result);
}

export async function getTelegramMedia(id) {
  const db = await getMongoDb();
  const filter = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { id: String(id) };
  return normalizeDocument(await db.collection("telegramMedia").findOne(filter));
}

export async function findByTelegramMessage(chatId, messageId) {
  const db = await getMongoDb();
  return normalizeDocument(await db.collection("telegramMedia").findOne({
    telegramChatId: String(chatId),
    telegramMessageId: Number(messageId),
  }));
}

export async function updateTelegramReference(id, fileReference) {
  const db = await getMongoDb();
  const filter = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { id: String(id) };
  const result = await db.collection("telegramMedia").findOneAndUpdate(
    filter,
    { $set: { fileReference: String(fileReference) } },
    { returnDocument: "after" },
  );
  return normalizeDocument(result);
}

export async function createIndexingJob(input) {
  const db = await getMongoDb();
  const document = {
    ...input,
    status: input.status || "queued",
    retryCount: Number(input.retryCount || 0),
    createdAt: new Date(),
    startedAt: input.startedAt || null,
  };
  const result = await db.collection("indexingJobs").insertOne(document);
  return normalizeDocument({ ...document, _id: result.insertedId });
}

export async function getIndexingJob(id) {
  const db = await getMongoDb();
  const filter = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { id: String(id) };
  return normalizeDocument(await db.collection("indexingJobs").findOne(filter));
}

export async function updateIndexingJob(id, changes) {
  const db = await getMongoDb();
  const filter = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { id: String(id) };
  const result = await db.collection("indexingJobs").findOneAndUpdate(
    filter,
    { $set: changes },
    { returnDocument: "after" },
  );
  return normalizeDocument(result);
}

export async function completeIndexingJob(id, messageId) {
  return updateIndexingJob(id, {
    status: "completed",
    lastProcessedMessageId: messageId == null ? undefined : Number(messageId),
    completedAt: new Date(),
  });
}

export async function failIndexingJob(id, errorMessage) {
  return updateIndexingJob(id, {
    status: "failed",
    errorMessage: String(errorMessage).slice(0, 2000),
    completedAt: new Date(),
  });
}

export async function cancelIndexingJob(id) {
  return updateIndexingJob(id, { status: "stopped", completedAt: new Date() });
}

export async function pauseIndexingJob(id) {
  return updateIndexingJob(id, { status: "paused", pausedAt: new Date() });
}

export async function resumeIndexingJob(id) {
  return updateIndexingJob(id, { status: "queued", pausedAt: null, completedAt: null, errorMessage: null });
}

export async function retryIndexingJob(id) {
  return updateIndexingJob(id, {
    status: "queued",
    retryCount: 1,
    completedAt: null,
    errorMessage: null,
  });
}

export async function getIndexingJobs(limit = 100) {
  const db = await getMongoDb();
  const documents = await db.collection("indexingJobs")
    .find({})
    .sort({ createdAt: -1 })
    .limit(Math.max(1, Math.min(500, Number(limit) || 100)))
    .toArray();
  return documents.map(normalizeDocument);
}

export async function claimNextIndexingJob(workerId, leaseToken, leaseTtlMs = 60000) {
  const db = await getMongoDb();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + leaseTtlMs);
  const result = await db.collection("indexingJobs").findOneAndUpdate(
    {
      $and: [
        { status: { $in: ["queued", "running"] } },
        { $or: [{ leaseExpiresAt: { $lte: now } }, { leaseExpiresAt: { $exists: false } }, { leaseExpiresAt: null }] },
      ],
    },
    {
      $set: {
        status: "running",
        workerId: String(workerId),
        leaseToken: String(leaseToken),
        leaseExpiresAt: expiresAt,
        leaseVersion: 1,
        startedAt: now,
        lastHeartbeatAt: now,
      },
    },
    { sort: { createdAt: 1 }, returnDocument: "after" },
  );
  return normalizeDocument(result);
}

export async function heartbeatIndexingJob(id, leaseToken, changes = {}) {
  const db = await getMongoDb();
  const filter = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { id: String(id) };
  const result = await db.collection("indexingJobs").findOneAndUpdate(
    { ...filter, leaseToken: String(leaseToken), leaseExpiresAt: { $gt: new Date() } },
    {
      $set: {
        ...changes,
        lastHeartbeatAt: new Date(),
      },
    },
    { returnDocument: "after" },
  );
  return normalizeDocument(result);
}

export async function updateIndexingProgress(id, leaseToken, progress) {
  return heartbeatIndexingJob(id, leaseToken, {
    currentMessageId: progress.currentMessageId ?? null,
    lastProcessedMessageId: progress.lastProcessedMessageId ?? null,
    totalProcessedMessages: Number(progress.totalProcessedMessages || 0),
    discoveredMediaCount: Number(progress.discoveredMediaCount || 0),
    duplicateCount: Number(progress.duplicateCount || 0),
    failedCount: Number(progress.failedCount || 0),
  });
}

export async function releaseIndexingJob(id, leaseToken, status = "queued") {
  const db = await getMongoDb();
  const filter = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { id: String(id) };
  const result = await db.collection("indexingJobs").findOneAndUpdate(
    { ...filter, leaseToken: String(leaseToken) },
    {
      $set: {
        status,
        workerId: null,
        leaseToken: null,
        leaseExpiresAt: null,
        lastHeartbeatAt: new Date(),
      },
    },
    { returnDocument: "after" },
  );
  return normalizeDocument(result);
}

export async function recoverStaleIndexingJobs(staleBefore = new Date(Date.now() - 60000)) {
  const db = await getMongoDb();
  const result = await db.collection("indexingJobs").updateMany(
    {
      status: "running",
      $or: [
        { leaseExpiresAt: { $lte: staleBefore } },
        { leaseExpiresAt: { $exists: false } },
        { leaseExpiresAt: null },
      ],
    },
    {
      $set: {
        status: "queued",
        workerId: null,
        leaseToken: null,
        leaseExpiresAt: null,
        lastHeartbeatAt: new Date(),
      },
      $inc: { retryCount: 1 },
    },
  );
  return result.modifiedCount;
}

export async function getTelegramGroupSettings(chatId) {
  const db = await getMongoDb();
  return normalizeDocument(await db.collection("telegramGroupSettings").findOne({ chatId: String(chatId) }));
}

export async function upsertTelegramGroupSettings(chatId, changes, updatedBy) {
  const db = await getMongoDb();
  const now = new Date();
  const result = await db.collection("telegramGroupSettings").findOneAndUpdate(
    { chatId: String(chatId) },
    { $set: { ...changes, chatId: String(chatId), updatedBy: String(updatedBy), updatedAt: now }, $setOnInsert: { createdAt: now } },
    { upsert: true, returnDocument: "after" },
  );
  return normalizeDocument(result);
}

export async function getForceSubscriptionSettings() {
  const db = await getMongoDb();
  return normalizeDocument(await db.collection("telegramSubscriptionSettings").findOne({ scope: "global" }));
}

export async function upsertForceSubscriptionSettings(changes, updatedBy) {
  const db = await getMongoDb();
  const now = new Date();
  const result = await db.collection("telegramSubscriptionSettings").findOneAndUpdate(
    { scope: "global" },
    { $set: { ...changes, scope: "global", updatedBy: String(updatedBy), updatedAt: now }, $setOnInsert: { createdAt: now } },
    { upsert: true, returnDocument: "after" },
  );
  return normalizeDocument(result);
}

export async function upsertMediaPartGroup(input) {
  const db = await getMongoDb();
  const document = {
    mediaTitleKey: String(input.mediaTitleKey),
    mediaType: String(input.mediaType || "movie"),
    releaseYear: input.releaseYear ? Number(input.releaseYear) : null,
    telegramMediaIds: (input.telegramMediaIds || []).map(String),
    partNumbers: (input.partNumbers || []).map(Number).filter(Number.isFinite),
    confidence: Number(input.confidence || 0),
    manuallyCorrected: input.manuallyCorrected === true,
    updatedAt: new Date(),
  };
  const result = await db.collection("mediaPartGroups").findOneAndUpdate(
    { mediaTitleKey: document.mediaTitleKey, mediaType: document.mediaType, releaseYear: document.releaseYear },
    { $set: document, $setOnInsert: { createdAt: new Date() } },
    { upsert: true, returnDocument: "after" },
  );
  return normalizeDocument(result);
}

export async function getMediaPartGroups(limit = 100) {
  const db = await getMongoDb();
  const documents = await db.collection("mediaPartGroups")
    .find({})
    .sort({ updatedAt: -1 })
    .limit(Math.max(1, Math.min(500, Number(limit) || 100)))
    .toArray();
  return documents.map(normalizeDocument);
}

export async function getTelegramBrowseSummary(limit = 12) {
  const db = await getMongoDb();
  const boundedLimit = Math.max(1, Math.min(50, Number(limit) || 12));
  const [recent, sources, qualities, languages] = await Promise.all([
    db.collection("mediaItems").find({}).sort({ updatedAt: -1 }).limit(boundedLimit).project({ title: 1, mediaType: 1, releaseYear: 1, updatedAt: 1 }).toArray(),
    db.collection("mediaSources").aggregate([
      { $match: { isActive: { $ne: false }, isAvailable: { $ne: false } } },
      { $group: { _id: "$mediaId", count: { $sum: 1 }, quality: { $first: "$quality" }, language: { $first: "$language" } } },
      { $sort: { count: -1 } },
      { $limit: boundedLimit },
    ]).toArray(),
    db.collection("mediaSources").aggregate([
      { $match: { isActive: { $ne: false }, isAvailable: { $ne: false } } },
      { $group: { _id: { $ifNull: ["$quality", "Unknown"] }, count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: boundedLimit },
    ]).toArray(),
    db.collection("mediaSources").aggregate([
      { $match: { isActive: { $ne: false }, isAvailable: { $ne: false } } },
      { $group: { _id: { $ifNull: ["$language", "Unknown"] }, count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: boundedLimit },
    ]).toArray(),
  ]);
  return {
    recent: recent.map(normalizeDocument),
    popularSourceIds: sources.map((row) => String(row._id)),
    qualities: qualities.map((row) => ({ value: row._id, count: row.count })),
    languages: languages.map((row) => ({ value: row._id, count: row.count })),
  };
}

export async function createTelegramSearchSession(input) {
  const db = await getMongoDb();
  const now = new Date();
  const document = {
    sessionId: String(input.sessionId),
    chatId: String(input.chatId),
    userId: String(input.userId),
    query: String(input.query || "").slice(0, 120),
    filters: input.filters && typeof input.filters === "object" ? input.filters : {},
    createdAt: now,
    expiresAt: new Date(input.expiresAt || now.getTime() + 10 * 60 * 1000),
  };
  await db.collection("telegramSearchSessions").insertOne(document);
  return normalizeDocument(document);
}

export async function getTelegramSearchSession(sessionId) {
  const db = await getMongoDb();
  return normalizeDocument(await db.collection("telegramSearchSessions").findOne({
    sessionId: String(sessionId),
    expiresAt: { $gt: new Date() },
  }));
}

export async function deleteTelegramSearchSession(sessionId) {
  const db = await getMongoDb();
  return (await db.collection("telegramSearchSessions").deleteOne({ sessionId: String(sessionId) })).deletedCount === 1;
}

export async function consumeTelegramCallbackNonce(nonce, ttlMs = 10 * 60 * 1000) {
  const db = await getMongoDb();
  const now = new Date();
  try {
    await db.collection("telegramCallbackConsumptions").insertOne({
      nonce: String(nonce).slice(0, 100),
      createdAt: now,
      expiresAt: new Date(now.getTime() + Math.max(1000, Math.min(24 * 60 * 60 * 1000, Number(ttlMs) || 600000))),
    });
    return true;
  } catch (error) {
    if (isDuplicateKeyError(error)) return false;
    throw error;
  }
}

export async function updateTelegramSearchSession(sessionId, changes) {
  const db = await getMongoDb();
  const result = await db.collection("telegramSearchSessions").findOneAndUpdate(
    { sessionId: String(sessionId), expiresAt: { $gt: new Date() } },
    { $set: changes },
    { returnDocument: "after" },
  );
  return normalizeDocument(result);
}

export async function savePlaybackProgress(input) {
  const db = await getMongoDb();
  const now = new Date();
  const playbackPosition = Number(input.playbackPosition);
  const duration = Number(input.duration);
  if (!Number.isFinite(playbackPosition) || playbackPosition < 0 || playbackPosition > 86400 ||
      !Number.isFinite(duration) || duration < 0 || duration > 86400 ||
      (duration > 0 && playbackPosition > duration)) {
    throw new Error("Invalid playback progress.");
  }
  const result = await db.collection("playbackHistory").findOneAndUpdate(
    { userId: String(input.userId), mediaId: String(input.mediaId), episodeId: String(input.episodeId || "") },
    {
      $set: {
        playbackPosition,
        duration,
        completed: Boolean(input.completed),
        updatedAt: now,
        ...(input.sourceId ? { sourceId: String(input.sourceId) } : {}),
        ...(input.seriesId ? { seriesId: String(input.seriesId) } : {}),
        ...(input.seasonNumber != null ? { seasonNumber: Number(input.seasonNumber) } : {}),
        ...(input.episodeNumber != null ? { episodeNumber: Number(input.episodeNumber) } : {}),
      },
      $setOnInsert: { userId: String(input.userId), mediaId: String(input.mediaId), episodeId: String(input.episodeId || "") },
    },
    { upsert: true, returnDocument: "after" },
  );
  return normalizeDocument(result);
}

export async function getPlaybackHistory(userId, mediaId, episodeId = "") {
  const db = await getMongoDb();
  return normalizeDocument(await db.collection("playbackHistory").findOne({
    userId: String(userId),
    mediaId: String(mediaId),
    episodeId: String(episodeId),
  }));
}

export async function getUserPlaybackHistory(userId, limit = 100) {
  const db = await getMongoDb();
  const documents = await db.collection("playbackHistory")
    .find({ userId: String(userId) })
    .sort({ updatedAt: -1 })
    .limit(Math.max(1, Math.min(500, Number(limit) || 100)))
    .toArray();
  return documents.map(normalizeDocument);
}

export async function deletePlaybackHistory(userId, mediaId, episodeId = "") {
  const db = await getMongoDb();
  return (await db.collection("playbackHistory").deleteOne({
    userId: String(userId),
    mediaId: String(mediaId),
    episodeId: String(episodeId),
  })).deletedCount === 1;
}

export async function addToWatchlist(input) {
  const db = await getMongoDb();
  const now = new Date();
  const result = await db.collection("watchlists").findOneAndUpdate(
    { userId: String(input.userId), mediaId: String(input.mediaId) },
    {
      $set: {
        mediaType: String(input.mediaType),
        updatedAt: now,
      },
      $setOnInsert: {
        userId: String(input.userId),
        mediaId: String(input.mediaId),
        createdAt: now,
      },
    },
    { upsert: true, returnDocument: "after" },
  );
  return normalizeDocument(result);
}

export async function removeFromWatchlist(userId, mediaId) {
  const db = await getMongoDb();
  return (await db.collection("watchlists").deleteOne({
    userId: String(userId),
    mediaId: String(mediaId),
  })).deletedCount === 1;
}

export async function getWatchlistItem(userId, mediaId) {
  const db = await getMongoDb();
  return normalizeDocument(await db.collection("watchlists").findOne({
    userId: String(userId),
    mediaId: String(mediaId),
  }));
}

export async function getUserWatchlist(userId, limit = 100) {
  const db = await getMongoDb();
  const documents = await db.collection("watchlists")
    .find({ userId: String(userId) })
    .sort({ updatedAt: -1 })
    .limit(Math.max(1, Math.min(500, Number(limit) || 100)))
    .toArray();
  return documents.map(normalizeDocument);
}

export async function getContinueWatching(userId, limit = 100) {
  const db = await getMongoDb();
  const documents = await db.collection("playbackHistory")
    .find({ userId: String(userId), completed: { $ne: true } })
    .sort({ updatedAt: -1 })
    .limit(Math.max(1, Math.min(500, Number(limit) || 100)))
    .toArray();
  return documents.map(normalizeDocument);
}

export async function upsertUser(input) {
  const db = await getMongoDb();
  const now = new Date();
  const email = String(input.email).trim().toLowerCase();
  const result = await db.collection("users").findOneAndUpdate(
    { email },
    {
      $set: { email, passwordHash: String(input.passwordHash), role: input.role === "owner" ? "owner" : "user", updatedAt: now },
      $setOnInsert: { createdAt: now },
    },
    { upsert: true, returnDocument: "after" },
  );
  return normalizeDocument(result);
}

export async function getUserByEmail(email) {
  const db = await getMongoDb();
  return normalizeDocument(await db.collection("users").findOne({ email: String(email).trim().toLowerCase() }));
}

export async function getUserById(id) {
  const db = await getMongoDb();
  const filter = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { id: String(id) };
  return normalizeDocument(await db.collection("users").findOne(filter));
}

export async function getAllUsers(limit = 100) {
  const db = await getMongoDb();
  const documents = await db.collection("users")
    .find({}, { projection: { passwordHash: 0 } })
    .limit(Math.max(1, Math.min(500, Number(limit) || 100)))
    .toArray();
  return documents.map(normalizeDocument);
}

export async function getOwnerUsersPage({ page = 1, limit = 20, query = "" } = {}) {
  const db = await getMongoDb();
  const pageNumber = Math.max(1, Number(page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(limit) || 20));
  const filter = {};
  const cleanQuery = String(query).trim();
  if (cleanQuery) filter.email = { $regex: cleanQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
  const total = await db.collection("users").countDocuments(filter);
  const documents = await db.collection("users")
    .find(filter, { projection: { passwordHash: 0 } })
    .sort({ createdAt: -1 })
    .skip((pageNumber - 1) * pageSize)
    .limit(pageSize)
    .toArray();
  return {
    users: documents.map(normalizeDocument),
    page: pageNumber,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
}

export async function setUserSuspended(id, suspended, metadata = {}) {
  const db = await getMongoDb();
  const filter = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { id: String(id) };
  const update = suspended
    ? { $set: { status: "suspended", suspendedAt: new Date(), suspendedReason: String(metadata.reason || "").slice(0, 500) } }
    : { $set: { status: "active", suspendedReason: null }, $unset: { suspendedAt: "" } };
  const result = await db.collection("users").findOneAndUpdate(
    filter,
    update,
    { returnDocument: "after", projection: { passwordHash: 0 } },
  );
  return normalizeDocument(result);
}

export async function revokeUserAuthSessions(userId) {
  const db = await getMongoDb();
  return (await db.collection("authSessions").deleteMany({ userId: String(userId) })).deletedCount;
}

export async function createAdminAuditLog(input) {
  const db = await getMongoDb();
  const document = {
    actorId: String(input.actorId),
    action: String(input.action).slice(0, 100),
    targetType: String(input.targetType).slice(0, 100),
    targetId: String(input.targetId).slice(0, 100),
    outcome: input.outcome === "failure" ? "failure" : "success",
    metadata: input.metadata && typeof input.metadata === "object" ? input.metadata : {},
    createdAt: new Date(),
  };
  const result = await db.collection("adminAuditLogs").insertOne(document);
  return normalizeDocument({ ...document, _id: result.insertedId });
}

export async function getAdminAuditLogs({ page = 1, limit = 20, action = "", actorId = "", targetType = "", from = null, to = null } = {}) {
  const db = await getMongoDb();
  const pageNumber = Math.max(1, Number(page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(limit) || 20));
  const filter = {};
  if (action) filter.action = { $regex: String(action).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
  if (actorId) filter.actorId = String(actorId);
  if (targetType) filter.targetType = String(targetType);
  if (from || to) {
    filter.createdAt = {};
    if (from) filter.createdAt.$gte = new Date(from);
    if (to) filter.createdAt.$lte = new Date(to);
  }
  const total = await db.collection("adminAuditLogs").countDocuments(filter);
  const documents = await db.collection("adminAuditLogs")
    .find(filter)
    .sort({ createdAt: -1 })
    .skip((pageNumber - 1) * pageSize)
    .limit(pageSize)
    .toArray();
  return { logs: documents.map(normalizeDocument), page: pageNumber, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

export async function createPlaybackFailure(input) {
  const db = await getMongoDb();
  const document = {
    mediaId: String(input.mediaId || "").slice(0, 100),
    sourceId: input.sourceId ? String(input.sourceId).slice(0, 100) : null,
    category: ["source_unavailable", "authorization", "expired_session", "streaming", "unknown"].includes(input.category)
      ? input.category
      : "unknown",
    safeMessage: String(input.safeMessage || "").slice(0, 300),
    correlationId: input.correlationId ? String(input.correlationId).slice(0, 100) : null,
    createdAt: new Date(),
  };
  const result = await db.collection("playbackFailures").insertOne(document);
  return normalizeDocument({ ...document, _id: result.insertedId });
}

export async function createPlaybackTelemetry(input) {
  const db = await getMongoDb();
  const document = {
    mediaId: String(input.mediaId || "").slice(0, 100),
    sourceId: input.sourceId ? String(input.sourceId).slice(0, 100) : null,
    event: ["startup", "waiting", "playing", "error", "qualitychange"].includes(input.event)
      ? input.event
      : "unknown",
    quality: input.quality ? String(input.quality).slice(0, 100) : null,
    auto: typeof input.auto === "boolean" ? input.auto : null,
    positionSeconds: Number.isFinite(Number(input.positionSeconds)) ? Math.max(0, Number(input.positionSeconds)) : null,
    userId: input.userId ? String(input.userId).slice(0, 100) : null,
    createdAt: new Date(),
  };
  const result = await db.collection("playbackTelemetry").insertOne(document);
  return normalizeDocument({ ...document, _id: result.insertedId });
}

export async function cleanupOrphanedMediaReferences() {
  const db = await getMongoDb();
  const mediaItems = await db.collection("mediaItems").find({}, { projection: { _id: 1, id: 1 } }).toArray();
  const validMediaIds = new Set(mediaItems.flatMap((item) => [
    normalizeId(item._id),
    typeof item.id === "string" ? item.id : "",
  ].filter(Boolean)));

  const sourceMediaIds = await db.collection("mediaSources").distinct("mediaId");
  const orphanMediaIds = sourceMediaIds
    .map(String)
    .filter((mediaId) => mediaId && !validMediaIds.has(mediaId));
  if (!orphanMediaIds.length) {
    return { orphanMediaIds: [], deletedSources: 0, deletedReferences: 0 };
  }

  const sourceResult = await db.collection("mediaSources").deleteMany({ mediaId: { $in: orphanMediaIds } });
  const referenceCollections = [
    "playbackHistory",
    "watchlists",
    "playbackSessions",
    "playbackFailures",
    "playbackTelemetry",
  ];
  let deletedReferences = 0;
  for (const collectionName of referenceCollections) {
    deletedReferences += (await db.collection(collectionName).deleteMany({ mediaId: { $in: orphanMediaIds } })).deletedCount;
  }
  return {
    orphanMediaIds,
    deletedSources: sourceResult.deletedCount,
    deletedReferences,
  };
}

export async function getPlaybackFailures({ page = 1, limit = 20, mediaId = "", sourceId = "", category = "", from = null, to = null } = {}) {
  const db = await getMongoDb();
  const pageNumber = Math.max(1, Number(page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(limit) || 20));
  const filter = {};
  if (mediaId) filter.mediaId = String(mediaId);
  if (sourceId) filter.sourceId = String(sourceId);
  if (category) filter.category = String(category);
  if (from || to) {
    filter.createdAt = {};
    if (from) filter.createdAt.$gte = new Date(from);
    if (to) filter.createdAt.$lte = new Date(to);
  }
  const [total, documents, summary] = await Promise.all([
    db.collection("playbackFailures").countDocuments(filter),
    db.collection("playbackFailures").find(filter).sort({ createdAt: -1 }).skip((pageNumber - 1) * pageSize).limit(pageSize).toArray(),
    db.collection("playbackFailures").aggregate([
      ...(Object.keys(filter).length ? [{ $match: filter }] : []),
      { $group: { _id: "$category", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]).toArray(),
  ]);
  return { failures: documents.map(normalizeDocument), summary: summary.map((row) => ({ category: row._id, count: row.count })), page: pageNumber, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

export async function getOwnerDashboardOverview() {
  const db = await getMongoDb();
  const now = new Date();
  const [
    users,
    activeSessions,
    mediaItems,
    movies,
    tv,
    channels,
    jobs,
    activeJobs,
    failedJobs,
    sources,
    availableSources,
    playbackHistory,
    watchlists,
  ] = await Promise.all([
    db.collection("users").countDocuments({}),
    db.collection("authSessions").countDocuments({ expiresAt: { $gt: now } }),
    db.collection("mediaItems").countDocuments({}),
    db.collection("mediaItems").countDocuments({ mediaType: "movie" }),
    db.collection("mediaItems").countDocuments({ mediaType: "tv" }),
    db.collection("telegramChannels").countDocuments({}),
    db.collection("indexingJobs").countDocuments({}),
    db.collection("indexingJobs").countDocuments({ status: { $in: ["queued", "running", "paused"] } }),
    db.collection("indexingJobs").countDocuments({ status: "failed" }),
    db.collection("mediaSources").countDocuments({}),
    db.collection("mediaSources").countDocuments({ isActive: { $ne: false }, isAvailable: { $ne: false } }),
    db.collection("playbackHistory").countDocuments({}),
    db.collection("watchlists").countDocuments({}),
  ]);
  return {
    totalUsers: users,
    activeUserSessions: activeSessions,
    indexedMedia: mediaItems,
    movies,
    tvSeries: tv,
    telegramChannels: channels,
    indexingJobs: jobs,
    activeIndexingJobs: activeJobs,
    failedIndexingJobs: failedJobs,
    mediaSources: sources,
    availableMediaSources: availableSources,
    playbackHistoryRecords: playbackHistory,
    watchlistRecords: watchlists,
  };
}

export async function getOwnerMediaCatalogue({ page = 1, limit = 20, query = "", type = "" } = {}) {
  const db = await getMongoDb();
  const pageNumber = Math.max(1, Number(page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(limit) || 20));
  const filter = {};
  if (query) filter.title = { $regex: String(query).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
  if (["movie", "tv"].includes(type)) filter.mediaType = type;
  const [total, documents] = await Promise.all([
    db.collection("mediaItems").countDocuments(filter),
    db.collection("mediaItems").find(filter).sort({ updatedAt: -1, title: 1 }).skip((pageNumber - 1) * pageSize).limit(pageSize).toArray(),
  ]);
  const ids = documents.map((item) => String(item._id));
  const sourceCounts = await db.collection("mediaSources").aggregate([
    { $match: { mediaId: { $in: ids } } },
    { $group: { _id: "$mediaId", count: { $sum: 1 }, available: { $sum: { $cond: [{ $ne: ["$isAvailable", false] }, 1, 0] } } } },
  ]).toArray();
  const counts = new Map(sourceCounts.map((row) => [String(row._id), row]));
  const media = documents.map(normalizeDocument).map((item) => {
    const count = counts.get(String(item.id)) || { count: 0, available: 0 };
    return { id: item.id, title: item.title, mediaType: item.mediaType, releaseYear: item.releaseYear ?? null, sourceCount: count.count, availableSourceCount: count.available };
  });
  return { media, page: pageNumber, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

export async function getOwnerMediaSourcesPage({ page = 1, limit = 20, mediaId = "" } = {}) {
  const db = await getMongoDb();
  const pageNumber = Math.max(1, Number(page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(limit) || 20));
  const filter = {};
  if (mediaId) filter.mediaId = String(mediaId);
  const [total, documents] = await Promise.all([
    db.collection("mediaSources").countDocuments(filter),
    db.collection("mediaSources").find(filter).sort({ updatedAt: -1 }).skip((pageNumber - 1) * pageSize).limit(pageSize).toArray(),
  ]);
  const mediaIds = [...new Set(documents.map((source) => String(source.mediaId)).filter(Boolean))]
    .map((id) => ObjectId.isValid(id) ? new ObjectId(id) : null).filter(Boolean);
  const media = mediaIds.length ? await db.collection("mediaItems").find({ _id: { $in: mediaIds } }).project({ title: 1 }).toArray() : [];
  const titles = new Map(media.map((item) => [String(item._id), item.title]));
  const sources = documents.map((source) => ({
    id: normalizeId(source._id),
    mediaId: String(source.mediaId),
    mediaTitle: titles.get(String(source.mediaId)) || null,
    provider: source.provider,
    sourceType: source.sourceType,
    status: source.status ?? (source.isAvailable === false ? "unavailable" : "unknown"),
    isActive: source.isActive !== false,
    isAvailable: source.isAvailable !== false,
    lastCheckedAt: source.lastCheckedAt ?? null,
  }));
  return { sources, page: pageNumber, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}

export async function getOwnerWorkerObservability(staleAfterMs = 120000) {
  const db = await getMongoDb();
  const now = Date.now();
  const jobs = await db.collection("indexingJobs")
    .find({ workerId: { $nin: [null, ""] } })
    .sort({ lastHeartbeatAt: -1, updatedAt: -1 })
    .limit(100)
    .toArray();
  const workers = new Map();
  for (const job of jobs) {
    const workerId = String(job.workerId);
    if (!workers.has(workerId)) workers.set(workerId, { workerId, lastHeartbeatAt: null, currentJob: null, recentFailures: 0 });
    const worker = workers.get(workerId);
    const heartbeat = job.lastHeartbeatAt ? new Date(job.lastHeartbeatAt) : null;
    if (!worker.lastHeartbeatAt || (heartbeat && heartbeat > worker.lastHeartbeatAt)) worker.lastHeartbeatAt = heartbeat;
    if (job.status === "running") worker.currentJob = normalizeDocument(job);
  }
  const recentFailures = await db.collection("indexingJobs").find({ status: "failed" }).sort({ completedAt: -1 }).limit(20).toArray();
  for (const [workerId, worker] of workers) {
    const heartbeatTime = worker.lastHeartbeatAt ? new Date(worker.lastHeartbeatAt).getTime() : 0;
    worker.status = !heartbeatTime ? "unknown" : now - heartbeatTime <= staleAfterMs ? "running" : "stale";
    worker.recentFailures = recentFailures.filter((job) => String(job.workerId || "") === workerId).length;
  }
  return { workers: [...workers.values()], recentFailures: recentFailures.map(normalizeDocument).slice(0, 20), observedAt: new Date() };
}

export async function getOwnerAnalyticsRange({ from, to } = {}) {
  const db = await getMongoDb();
  const start = from ? new Date(from) : null;
  const end = to ? new Date(to) : null;
  if ((start && Number.isNaN(start.getTime())) || (end && Number.isNaN(end.getTime()))) throw new Error("Invalid date range.");
  if (start && end && start > end) throw new Error("Invalid date range.");
  const range = {};
  if (start || end) {
    if (start) range.$gte = start;
    if (end) range.$lte = end;
  }
  const dateMatch = (field) => start || end ? [{ $match: { [field]: range } }] : [];
  const [registrations, playback, failures, jobs, watchlists, media] = await Promise.all([
    db.collection("users").aggregate([...dateMatch("createdAt"), { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } }, { $sort: { _id: 1 } }]).toArray(),
    db.collection("playbackHistory").aggregate([...dateMatch("updatedAt"), { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$updatedAt" } }, count: { $sum: 1 } } }, { $sort: { _id: 1 } }]).toArray(),
    db.collection("playbackFailures").aggregate([...dateMatch("createdAt"), { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } }, { $sort: { _id: 1 } }]).toArray(),
    db.collection("indexingJobs").aggregate([...dateMatch("createdAt"), { $group: { _id: "$status", count: { $sum: 1 } } }]).toArray(),
    db.collection("watchlists").aggregate([...dateMatch("createdAt"), { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } }, { $sort: { _id: 1 } }]).toArray(),
    db.collection("mediaItems").aggregate([...dateMatch("createdAt"), { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } }, count: { $sum: 1 } } }, { $sort: { _id: 1 } }]).toArray(),
  ]);
  return {
    registrations: registrations.map((row) => ({ date: row._id, count: row.count })),
    playbackActivity: playback.map((row) => ({ date: row._id, count: row.count })),
    playbackFailures: failures.map((row) => ({ date: row._id, count: row.count })),
    indexingJobs: jobs.map((row) => ({ status: row._id, count: row.count })),
    watchlistAdditions: watchlists.map((row) => ({ date: row._id, count: row.count })),
    recentlyIndexedMedia: media.map((row) => ({ date: row._id, count: row.count })),
  };
}

export async function updateUserRole(id, role) {
  if (!["owner", "user"].includes(role)) throw new Error("Invalid role.");
  const db = await getMongoDb();
  const filter = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { id: String(id) };
  const result = await db.collection("users").findOneAndUpdate(
    filter,
    { $set: { role, updatedAt: new Date() } },
    { returnDocument: "after", projection: { passwordHash: 0 } },
  );
  return normalizeDocument(result);
}

export async function createAuthSession(input) {
  const db = await getMongoDb();
  const document = {
    tokenHash: String(input.tokenHash),
    csrfHash: String(input.csrfHash),
    userId: String(input.userId),
    role: input.role === "owner" ? "owner" : "user",
    createdAt: new Date(),
    expiresAt: new Date(input.expiresAt),
  };
  const result = await db.collection("authSessions").insertOne(document);
  return normalizeDocument({ ...document, _id: result.insertedId });
}

export async function getAuthSession(tokenHash) {
  const db = await getMongoDb();
  return normalizeDocument(await db.collection("authSessions").findOne({
    tokenHash: String(tokenHash),
    expiresAt: { $gt: new Date() },
  }));
}

export async function touchAuthSession(tokenHash, expiresAt) {
  const db = await getMongoDb();
  const result = await db.collection("authSessions").updateOne(
    { tokenHash: String(tokenHash), expiresAt: { $gt: new Date() } },
    { $set: { expiresAt: new Date(expiresAt), updatedAt: new Date() } },
  );
  return result.modifiedCount === 1 || result.matchedCount === 1;
}

export async function revokeAuthSession(tokenHash) {
  const db = await getMongoDb();
  return (await db.collection("authSessions").deleteOne({ tokenHash: String(tokenHash) })).deletedCount === 1;
}

export async function revokeUserSessions(userId) {
  const db = await getMongoDb();
  return (await db.collection("authSessions").deleteMany({ userId: String(userId) })).deletedCount;
}

export async function createPlaybackSession(input) {
  const db = await getMongoDb();
  const now = new Date();
  const document = {
    tokenHash: String(input.tokenHash),
    userId: String(input.userId),
    mediaId: String(input.mediaId),
    sourceId: String(input.sourceId),
    createdAt: now,
    expiresAt: new Date(input.expiresAt),
  };
  const result = await db.collection("playbackSessions").insertOne(document);
  return normalizeDocument({ ...document, _id: result.insertedId });
}

export async function getPlaybackSession(tokenHash) {
  const db = await getMongoDb();
  return normalizeDocument(await db.collection("playbackSessions").findOne({
    tokenHash: String(tokenHash),
    expiresAt: { $gt: new Date() },
  }));
}

export async function revokePlaybackSession(tokenHash) {
  const db = await getMongoDb();
  return (await db.collection("playbackSessions").deleteOne({ tokenHash: String(tokenHash) })).deletedCount === 1;
}


// -- On-demand job store (cross-dyno, TTL 30 min) -----------------------------

export async function createOnDemandJob(input) {
  const db = await getMongoDb();
  const now = new Date();
  const tmdbId = Number(input.tmdbId);
  const mediaType = String(input.mediaType);
  await db.collection("onDemandJobs").deleteMany({
    status: "searching",
    expiresAt: { $lte: now },
  });
  const existing = await db.collection("onDemandJobs").findOne({
    tmdbId,
    mediaType,
    status: "searching",
    expiresAt: { $gt: now },
  });
  if (existing) return { job: normalizeDocument(existing), created: false };

  const doc = {
    jobId: String(input.jobId),
    status: "searching",
    tmdbId,
    mediaType,
    title: String(input.title),
    year: input.year ? String(input.year) : "",
    createdAt: now,
    expiresAt: new Date(now.getTime() + 30 * 60 * 1000),
  };
  try {
    await db.collection("onDemandJobs").insertOne(doc);
    return { job: doc, created: true };
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      const duplicate = await db.collection("onDemandJobs").findOne({
        tmdbId,
        mediaType,
        status: "searching",
        expiresAt: { $gt: now },
      });
      if (duplicate) return { job: normalizeDocument(duplicate), created: false };
    }
    throw error;
  }
}

export async function getOnDemandJob(jobId) {
  const db = await getMongoDb();
  return normalizeDocument(await db.collection("onDemandJobs").findOne({ jobId: String(jobId) }));
}

export async function updateOnDemandJob(jobId, update) {
  const db = await getMongoDb();
  const result = await db.collection("onDemandJobs").findOneAndUpdate(
    { jobId: String(jobId) },
    { $set: { ...update, updatedAt: new Date() } },
    { returnDocument: "after" },
  );
  return normalizeDocument(result);
}
