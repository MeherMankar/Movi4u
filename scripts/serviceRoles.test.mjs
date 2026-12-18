import test from "node:test";
import assert from "node:assert/strict";
import { resolveServiceRole } from "./serviceRoles.mjs";

function credentials(extra = {}) {
  return {
    MONGO_URI: "mongodb://127.0.0.1/test",
    PORT: "8080",
    TELEGRAM_BOT_TOKEN: "bot-token",
    TELEGRAM_API_ID: "123",
    TELEGRAM_API_HASH: "hash",
    TELEGRAM_USERBOT_SESSION: "session",
    ...extra,
  };
}

test("no role flags fail closed", () => {
  assert.throws(() => resolveServiceRole(credentials()), /No service role configured/);
});

test("resolves canonical API, bot, and indexer roles", () => {
  assert.equal(resolveServiceRole(credentials({ MOVI4U_SERVICE_ROLE: "api" })), "api");
  assert.equal(resolveServiceRole(credentials({ MOVI4U_SERVICE_ROLE: "bot" })), "bot");
  assert.equal(resolveServiceRole(credentials({ MOVI4U_SERVICE_ROLE: "indexer" })), "indexer");
});

test("preserves legacy exactly-one-role configuration", () => {
  assert.equal(resolveServiceRole(credentials({ RUN_API: "true", RUN_BOT: "false", RUN_INDEXER: "false" })), "api");
  assert.equal(resolveServiceRole(credentials({ RUN_API: "false", RUN_BOT: "true", RUN_INDEXER: "false" })), "bot");
  assert.equal(resolveServiceRole(credentials({ RUN_API: "false", RUN_BOT: "false", RUN_INDEXER: "true" })), "indexer");
});

test("rejects conflicting and multi-role legacy flags", () => {
  assert.throws(() => resolveServiceRole(credentials({ MOVI4U_SERVICE_ROLE: "api", RUN_API: "false" })), /Conflicting/);
  assert.throws(() => resolveServiceRole(credentials({ RUN_API: "true", RUN_BOT: "true", RUN_INDEXER: "false" })), /Exactly one/);
  assert.throws(() => resolveServiceRole(credentials({ RUN_BOT: "true", ENABLE_TELEGRAM_BOT: "false" })), /Conflicting/);
});

test("validates role credentials", () => {
  assert.throws(() => resolveServiceRole({ MOVI4U_SERVICE_ROLE: "bot", MONGO_URI: "mongo" }), /TELEGRAM_BOT_TOKEN/);
  assert.throws(() => resolveServiceRole({ MOVI4U_SERVICE_ROLE: "indexer", MONGO_URI: "mongo" }), /MTProto indexer credentials/);
  assert.throws(() => resolveServiceRole({ MOVI4U_SERVICE_ROLE: "api", MONGO_URI: "mongo" }), /PORT/);
});

test("Render web service can infer API role from external URL", () => {
  assert.equal(resolveServiceRole(credentials({ RENDER_EXTERNAL_URL: "https://example.onrender.com" })), "api");
});
