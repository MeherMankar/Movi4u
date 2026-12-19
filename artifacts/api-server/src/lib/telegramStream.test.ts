import assert from "node:assert/strict";
import test from "node:test";
import { parseTelegramReference, telegramPostUrl } from "./telegramStream";

test("Telegram source references map to their Telegram post URLs", () => {
  assert.equal(telegramPostUrl("telegram:channel:-1001234567890:42"), "https://t.me/c/1234567890/42");
  assert.equal(parseTelegramReference("telegram%3Achannel%3A-1001234567890%3A42")?.messageId, 42);
});

test("invalid Telegram references do not produce external URLs", () => {
  assert.equal(telegramPostUrl("telegram:channel:-1001234567890:0"), null);
  assert.equal(telegramPostUrl("telegram:channel:-1001234567890:42%"), null);
});
