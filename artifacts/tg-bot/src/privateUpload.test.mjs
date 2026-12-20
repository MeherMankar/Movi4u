import test from "node:test";
import assert from "node:assert/strict";
import { copyPrivateTelegramUpload } from "./privateUpload.mjs";

const message = {
  message_id: 17,
  chat: { id: 501, type: "private" },
  video: {
    file_name: "Test.Video.2026.720p.mp4",
    mime_type: "video/mp4",
    file_size: 1000,
  },
};

test("copies an owner's private video to the configured private approved channel and indexes its new post", async () => {
  const calls = [];
  const result = await copyPrivateTelegramUpload({
    message,
    userId: 501,
    ownerId: "501",
    chatType: "private",
    storageChatId: "-1001234567890",
    tmdbApiKey: "test-tmdb-key",
    api: {
      getChat: async (chatId) => ({
        id: Number(chatId),
        type: "channel",
        title: "Private uploads",
      }),
      copyMessage: async (...args) => {
        calls.push(args);
        return { message_id: 203 };
      },
    },
    getChannels: async () => [{
      telegramChatId: "-1001234567890",
      title: "Private uploads",
      enabled: true,
      indexingEnabled: true,
    }],
    indexPost: async (copiedMessage, channel, options) => {
      assert.equal(copiedMessage.message_id, 203);
      assert.equal(copiedMessage.chat.id, -1001234567890);
      assert.equal(copiedMessage.video.file_name, message.video.file_name);
      assert.equal(channel.title, "Private uploads");
      assert.deepEqual(options, { tmdbApiKey: "test-tmdb-key" });
      return { status: "indexed", title: "Test Video" };
    },
  });

  assert.deepEqual(calls, [["-1001234567890", 501, 17]]);
  assert.deepEqual(result, {
    status: "indexed",
    title: "Test Video",
    storageChatId: "-1001234567890",
    copiedMessageId: 203,
  });
});

test("rejects non-owner uploads, unapproved storage channels, and public destinations", async () => {
  let copied = false;
  const dependencies = {
    message,
    userId: 999,
    ownerId: "501",
    chatType: "private",
    storageChatId: "-1001234567890",
    api: {
      getChat: async () => ({ id: -1001234567890, type: "channel" }),
      copyMessage: async () => {
        copied = true;
        return { message_id: 203 };
      },
    },
    getChannels: async () => [{
      telegramChatId: "-1001234567890",
      enabled: true,
      indexingEnabled: true,
    }],
    indexPost: async () => ({ status: "indexed" }),
  };

  assert.deepEqual(await copyPrivateTelegramUpload(dependencies), { status: "owner_only" });
  assert.deepEqual(await copyPrivateTelegramUpload({
    ...dependencies,
    userId: 501,
    getChannels: async () => [],
  }), { status: "storage_channel_not_approved" });
  assert.deepEqual(await copyPrivateTelegramUpload({
    ...dependencies,
    userId: 501,
    api: {
      ...dependencies.api,
      getChat: async () => ({
        id: -1001234567890,
        type: "channel",
        username: "public_uploads",
      }),
    },
  }), { status: "storage_channel_must_be_private" });
  assert.equal(copied, false);
});

test("rejects unsupported attachments without copying them", async () => {
  let copied = false;
  const result = await copyPrivateTelegramUpload({
    message: {
      message_id: 18,
      chat: { id: 501 },
      document: { file_name: "notes.txt", mime_type: "text/plain" },
    },
    userId: 501,
    ownerId: 501,
    chatType: "private",
    storageChatId: "-1001234567890",
    api: {
      getChat: async () => ({ id: -1001234567890, type: "channel" }),
      copyMessage: async () => {
        copied = true;
        return { message_id: 204 };
      },
    },
    getChannels: async () => [{
      telegramChatId: "-1001234567890",
      enabled: true,
      indexingEnabled: true,
    }],
    indexPost: async () => ({ status: "indexed" }),
  });

  assert.deepEqual(result, { status: "unsupported" });
  assert.equal(copied, false);
});
