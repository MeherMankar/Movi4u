import test from "node:test";
import assert from "node:assert/strict";
import {
  getTelegramSessionStartupDelayMs,
  waitForTelegramSessionStartup,
} from "./telegramSessionStartup.mjs";

test("delays Telegram session loading by 60 seconds by default on Heroku", () => {
  assert.equal(getTelegramSessionStartupDelayMs({ DYNO: "web.2" }), 60_000);
});

test("does not delay local session loading by default", () => {
  assert.equal(getTelegramSessionStartupDelayMs({}), 0);
});

test("allows a bounded explicit startup delay", () => {
  assert.equal(
    getTelegramSessionStartupDelayMs({ DYNO: "web.2", TELEGRAM_SESSION_STARTUP_DELAY_MS: "45000" }),
    45_000,
  );
  assert.equal(
    getTelegramSessionStartupDelayMs({ DYNO: "web.2", TELEGRAM_SESSION_STARTUP_DELAY_MS: "0" }),
    0,
  );
});

test("waits for the remaining startup delay before session lookup", async () => {
  const startedAt = Date.now();
  await waitForTelegramSessionStartup({
    DYNO: "web.2",
    TELEGRAM_SESSION_STARTUP_DELAY_MS: "40",
  }, startedAt);
  assert.ok(Date.now() - startedAt >= 30);
});

test("rejects invalid startup delay configuration", () => {
  assert.throws(
    () => getTelegramSessionStartupDelayMs({ TELEGRAM_SESSION_STARTUP_DELAY_MS: "invalid" }),
    /must be an integer from 0 to 120000/,
  );
});
