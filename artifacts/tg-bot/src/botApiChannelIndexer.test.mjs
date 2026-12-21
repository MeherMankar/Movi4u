import test from "node:test";
import assert from "node:assert/strict";
import { indexBotApiChannelPost } from "./botApiChannelIndexer.mjs";

function createDependencies(overrides = {}) {
  const records = {
    item: null,
    telegramMedia: [],
    mediaSource: null,
    tmdbCalls: 0,
  };
  return {
    records,
    dependencies: {
      findByTelegramMessageFn: async () => false,
      findMediaSourceByReferenceFn: async () => records.mediaSource,
      isDuplicateKeyErrorFn: () => false,
      createMediaSourceFn: async (source) => {
        records.mediaSource = { ...source, id: "source-1" };
        return records.mediaSource;
      },
      updateMediaSourceFn: async () => records.mediaSource,
      upsertMediaItemFn: async (item) => {
        records.item = item;
        return { id: "media-1" };
      },
      upsertTelegramMediaFn: async (media) => {
        records.telegramMedia.push(media);
        return media;
      },
      findTmdbApprovalFn: async () => {
        records.tmdbCalls++;
        return {
          type: "movie",
          hit: {
            id: 123,
            title: "Arrival",
            release_date: "2016-11-11",
            poster_path: "/arrival.jpg",
            genre_ids: [18],
          },
        };
      },
      ...overrides,
    },
  };
}

const message = {
  message_id: 42,
  date: 1_700_000_000,
  chat: { id: -1001234567890, title: "Films", username: "films_channel" },
  caption: "Arrival.2016.1080p.WEB-DL.x265",
  video: {
    file_name: "Arrival.2016.1080p.WEB-DL.x265.mp4",
    file_unique_id: "unique-123",
    file_id: "bot-api-file-123",
    file_size: 1024,
    mime_type: "video/mp4",
    duration: 120,
    width: 1920,
    height: 1080,
  },
};

test("indexes a Bot API channel video and links it to its media source", async () => {
  const { records, dependencies } = createDependencies();

  const result = await indexBotApiChannelPost(message, { title: "Films" }, {
    ...dependencies,
    tmdbApiKey: "tmdb-key",
  });

  assert.equal(result.status, "indexed");
  assert.equal(result.title, "Arrival");
  assert.equal(result.sourceReference, "telegram:channel:-1001234567890:42");
  assert.equal(records.item.tmdbId, 123);
  assert.ok(records.item.metadata.tags.includes("x265"));
  assert.equal(records.telegramMedia.length, 1);
  assert.equal(records.telegramMedia[0].fileUniqueId, "unique-123");
  assert.equal(records.telegramMedia[0].sourceId, "source-1");
  assert.equal(records.mediaSource.supportsRange, true);
  assert.equal(records.mediaSource.telegramFileId, "bot-api-file-123");
});

test("skips a previously indexed Bot API message before TMDB lookup", async () => {
  const { records, dependencies } = createDependencies({
    findByTelegramMessageFn: async () => true,
  });

  const result = await indexBotApiChannelPost(message, { title: "Films" }, dependencies);

  assert.deepEqual(result, { status: "duplicate" });
  assert.equal(records.tmdbCalls, 0);
  assert.equal(records.telegramMedia.length, 0);
});

test("ignores unsupported files and cam releases", async () => {
  const unsupported = { ...message, video: undefined, document: { file_name: "notes.pdf", mime_type: "application/pdf" } };
  const blocked = { ...message, caption: "CAMRip" };
  const { records, dependencies } = createDependencies();

  assert.equal((await indexBotApiChannelPost(unsupported, { title: "Films" }, dependencies)).status, "unsupported");
  assert.equal((await indexBotApiChannelPost(blocked, { title: "Films" }, dependencies)).status, "blocked_release");
  assert.equal(records.tmdbCalls, 0);
});

test("returns the parsed title and year when TMDB has no confident match", async () => {
  const { dependencies } = createDependencies({
    findTmdbApprovalFn: async () => null,
  });

  const result = await indexBotApiChannelPost({
    ...message,
    video: {
      ...message.video,
      file_name: "ENE.Repeat.2026.V2.1080p.WEBRip.mkv",
    },
  }, { title: "Films" }, dependencies);

  assert.deepEqual(result, {
    status: "unverified",
    parsedTitle: "ENE Repeat",
    releaseYear: 2026,
  });
});
