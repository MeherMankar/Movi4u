import test from "node:test";
import assert from "node:assert/strict";
import { callbackSigningSecret, makeSignedCallback, parseSignedCallback, verifyCallbackPayload } from "./callbackSecurity.mjs";

const botToken = "test-token";

test("signs and validates callback payload for expected context", () => {
  const callback = makeSignedCallback("s", "session123:2", { botToken, chatId: "-1001", userId: "42" });
  const parsed = parseSignedCallback(callback, "s");
  assert.ok(parsed);
  assert.equal(verifyCallbackPayload(parsed.token, parsed.payload, { botToken, chatId: "-1001", userId: "42" }), true);
});

test("rejects callback tampering", () => {
  const callback = makeSignedCallback("s", "session123:2", { botToken, chatId: "-1001", userId: "42" });
  const parsed = parseSignedCallback(callback, "s");
  assert.equal(verifyCallbackPayload(parsed.token, "session123:3", { botToken, chatId: "-1001", userId: "42" }), false);
});

test("rejects wrong user and wrong chat callbacks", () => {
  const callback = makeSignedCallback("browse", "movie:1", { botToken, chatId: "-1001", userId: "42" });
  const parsed = parseSignedCallback(callback, "browse");
  assert.equal(verifyCallbackPayload(parsed.token, parsed.payload, { botToken, chatId: "-1001", userId: "99" }), false);
  assert.equal(verifyCallbackPayload(parsed.token, parsed.payload, { botToken, chatId: "-1002", userId: "42" }), false);
});

test("rejects malformed callback data", () => {
  assert.equal(parseSignedCallback("browse_missing_signature", "browse"), null);
  assert.equal(parseSignedCallback("s_no_dot", "s"), null);
});

test("production callback signing does not fall back to Telegram bot token", () => {
  const previous = process.env.NODE_ENV;
  const previousSecret = process.env.CALLBACK_SIGNING_SECRET;
  process.env.NODE_ENV = "production";
  delete process.env.CALLBACK_SIGNING_SECRET;
  assert.equal(callbackSigningSecret("bot-token"), "");
  if (previous === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previous;
  if (previousSecret === undefined) delete process.env.CALLBACK_SIGNING_SECRET; else process.env.CALLBACK_SIGNING_SECRET = previousSecret;
});
