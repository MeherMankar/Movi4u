import { connectMongo, disconnectMongo } from "./index";

async function setupIndexes() {
  const { db } = await connectMongo();
  await Promise.all([
    db.collection("mediaItems").createIndex({ tmdbId: 1, mediaType: 1 }, { unique: true, sparse: true }),
    db.collection("mediaItems").createIndex({ title: 1 }),
    db.collection("mediaSources").createIndex({ provider: 1, sourceReference: 1 }, { unique: true }),
    db.collection("mediaSources").createIndex({ mediaId: 1 }),
    db.collection("mediaSources").createIndex({ status: 1, expiresAt: 1 }),
    db.collection("telegramChannels").createIndex({ telegramChatId: 1 }, { unique: true }),
    db.collection("telegramMedia").createIndex(
      { telegramChatId: 1, telegramMessageId: 1 },
      { unique: true },
    ),
    db.collection("telegramMedia").createIndex({ sourceId: 1 }),
    db.collection("indexingJobs").createIndex({ channelId: 1, status: 1 }),
    db.collection("playbackHistory").createIndex(
      { userId: 1, mediaId: 1, episodeId: 1 },
      { unique: true },
    ),
    db.collection("playbackHistory").createIndex({ userId: 1, updatedAt: -1 }),
  ]);
  await disconnectMongo();
  console.log("MongoDB collections and indexes are ready.");
}

setupIndexes().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
