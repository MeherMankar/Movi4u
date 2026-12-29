import assert from "node:assert/strict";
import test from "node:test";
import { decryptUserbotSession, encryptUserbotSession } from "@workspace/db/telegramSessionCrypto";
import {
  hasTelegramBotMtprotoCredentials,
  isTelegramAuthError,
  isTelegramDuplicateSessionError,
  isTelegramSessionInvalidError,
  parseTelegramReference,
  resolveTelegramSession,
  resolveTelegramSessionCandidates,
  telegramExternalUrl,
  telegramPostUrl,
} from "./telegramStream";

test("bot-token MTProto credentials do not require a userbot session", () => {
  assert.equal(hasTelegramBotMtprotoCredentials({
    TELEGRAM_API_ID: "12345",
    TELEGRAM_API_HASH: "api-hash",
    TELEGRAM_BOT_TOKEN: "bot-token",
  }), true);
  assert.equal(hasTelegramBotMtprotoCredentials({
    TELEGRAM_API_ID: "12345",
    TELEGRAM_BOT_TOKEN: "bot-token",
  }), false);
  assert.equal(hasTelegramBotMtprotoCredentials({
    TELEGRAM_API_ID: "invalid",
    TELEGRAM_API_HASH: "api-hash",
    TELEGRAM_BOT_TOKEN: "bot-token",
  }), false);
});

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

test("Telegram streaming returns configured and saved sessions as fallback candidates", async () => {
  const encryptedSession = encryptUserbotSession("persisted-session", "shared-secret");
  assert.deepEqual(await resolveTelegramSessionCandidates({
    configuredSession: "configured-session",
    loadEncryptedSession: async () => encryptedSession,
    secret: "shared-secret",
  }), [
    { session: "configured-session", source: "configured" },
    { session: "persisted-session", source: "saved" },
  ]);
});

test("Telegram auth errors identify revoked or unregistered sessions", () => {
  assert.equal(isTelegramAuthError(new Error("AUTH_KEY_UNREGISTERED")), true);
  assert.equal(isTelegramAuthError(new Error("SESSION_REVOKED")), true);
  assert.equal(isTelegramAuthError(new Error("Network timeout")), false);
});

test("Telegram duplicate-key errors are distinct from revoked sessions", () => {
  const duplicate = new Error("AUTH_KEY_DUPLICATED");
  assert.equal(isTelegramDuplicateSessionError(duplicate), true);
  assert.equal(isTelegramSessionInvalidError(duplicate), false);
  assert.equal(isTelegramAuthError(duplicate), true);
  assert.equal(isTelegramSessionInvalidError(new Error("AUTH_KEY_UNREGISTERED")), true);
});
