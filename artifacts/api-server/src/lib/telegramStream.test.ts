import assert from "node:assert/strict";
import test from "node:test";
import { decryptUserbotSession, encryptUserbotSession } from "@workspace/db/telegramSessionCrypto";
import { parseTelegramReference, resolveTelegramSession, telegramExternalUrl, telegramPostUrl } from "./telegramStream";

test("Telegram source references map to their Telegram post URLs", () => {
  assert.equal(telegramPostUrl("telegram:channel:-1001234567890:42"), "https://t.me/c/1234567890/42");
  assert.equal(parseTelegramReference("telegram%3Achannel%3A-1001234567890%3A42")?.messageId, 42);
});

test("invalid Telegram references do not produce external URLs", () => {
  assert.equal(telegramPostUrl("telegram:channel:-1001234567890:0"), null);
  assert.equal(telegramPostUrl("telegram:channel:-1001234567890:42%"), null);
});

test("Telegram bot deep links are preserved for external opening", () => {
  assert.equal(
    telegramExternalUrl("https://t.me/MoviBot?start=file-123"),
    "https://t.me/MoviBot?start=file-123",
  );
  assert.equal(telegramExternalUrl("https://example.com/MoviBot?start=file-123"), null);
});

test("Telegram streaming prefers an explicit session, then decrypts the saved Mongo session", async () => {
  const encryptedSession = encryptUserbotSession("persisted-session", "shared-secret");
  assert.equal(await resolveTelegramSession({
    configuredSession: "configured-session",
    loadEncryptedSession: async () => encryptedSession,
    secret: "shared-secret",
  }), "configured-session");
  assert.equal(await resolveTelegramSession({
    loadEncryptedSession: async () => encryptedSession,
    secret: "shared-secret",
  }), "persisted-session");
});

test("Telegram streaming without an env or saved session resolves to empty", async () => {
  assert.equal(await resolveTelegramSession({
    configuredSession: "",
    loadEncryptedSession: async () => "",
    secret: "shared-secret",
  }), "");
});
