import test from "node:test";
import assert from "node:assert/strict";
import { makeSignedCallback, parseSignedCallback, verifyCallbackPayload } from "./callbackSecurity.mjs";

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
