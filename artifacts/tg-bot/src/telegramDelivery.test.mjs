import test from "node:test";
import assert from "node:assert/strict";
import { forwardIndexedTelegramFile, parseTelegramFileReference } from "./telegramDelivery.mjs";

test("parses only valid channel video references", () => {
  assert.deepEqual(parseTelegramFileReference("telegram:channel:-1001234567890:42"), {
    chatId: "-1001234567890",
    messageId: 42,
  });
  assert.equal(parseTelegramFileReference("telegram:channel:-123:42"), null);
  assert.equal(parseTelegramFileReference("telegram:channel:-100123:0"), null);
});

test("forwards a Telegram file only from an active approved source in a private chat", async () => {
  const calls = [];
  const result = await forwardIndexedTelegramFile({
    sourceId: "source-1",
    chatId: 55,
    chatType: "private",
    api: {
      forwardMessage: async (...args) => calls.push(args),
    },
    getMediaSource: async () => ({
      provider: "telegram",
      sourceReference: "telegram:channel:-1001234567890:42",
      isActive: true,
      isAvailable: true,
    }),
    getChannels: async () => [{
      telegramChannelId: "-1001234567890",
      enabled: true,
      indexingEnabled: true,
    }],
  });

  assert.deepEqual(result, { status: "sent" });
  assert.deepEqual(calls, [[55, "-1001234567890", 42]]);
});

test("does not deliver Telegram files into groups or from unapproved channels", async () => {
  let forwardCount = 0;
  const dependencies = {
    sourceId: "source-1",
    chatId: 55,
    api: { forwardMessage: async () => { forwardCount++; } },
    getMediaSource: async () => ({
      provider: "telegram",
      sourceReference: "telegram:channel:-1001234567890:42",
      isActive: true,
      isAvailable: true,
    }),
    getChannels: async () => [],
  };

  assert.deepEqual(await forwardIndexedTelegramFile({ ...dependencies, chatType: "group" }), {
    status: "private_chat_required",
  });
  assert.deepEqual(await forwardIndexedTelegramFile({ ...dependencies, chatType: "private" }), {
    status: "channel_not_approved",
  });
  assert.equal(forwardCount, 0);
});
