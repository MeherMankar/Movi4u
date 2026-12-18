import test from "node:test";
import assert from "node:assert/strict";
import { getTelegramChatId, parseChannelInput } from "./channelInput.mjs";

test("extracts a channel ID from a forwarded channel post", () => {
  assert.equal(parseChannelInput({
    forward_origin: { type: "channel", chat: { id: -1001234567890 } },
  }), "-1001234567890");
});

test("accepts channel usernames, links, and numeric IDs", () => {
  assert.equal(parseChannelInput({ text: "@MovieChannel" }), "@MovieChannel");
  assert.equal(parseChannelInput({ text: "MovieChannel" }), "@MovieChannel");
  assert.equal(parseChannelInput({ text: "https://t.me/MovieChannel/42" }), "@MovieChannel");
  assert.equal(parseChannelInput({ text: "https://t.me/c/1234567890/42" }), "-1001234567890");
  assert.equal(parseChannelInput({ text: "-1001234567890" }), "-1001234567890");
});

test("rejects unsupported or malformed channel input", () => {
  assert.equal(parseChannelInput({ text: "not a channel" }), null);
  assert.equal(parseChannelInput({ text: "https://example.com/MovieChannel" }), null);
  assert.equal(parseChannelInput({ text: "https://t.me/+invite-code" }), null);
});

test("converts resolved Telegram entities to bot-compatible chat IDs", () => {
  assert.equal(getTelegramChatId({ className: "Channel", id: 1234567890n }), "-1001234567890");
  assert.equal(getTelegramChatId({ className: "Chat", id: 12345 }), "-12345");
  assert.throws(() => getTelegramChatId({ className: "User", id: 12345 }), /not a channel or group/);
});
