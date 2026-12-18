import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  decryptUserbotSession,
  encryptUserbotSession,
  loadUserbotSession,
} from "./userbotSession.mjs";

test("configured session takes precedence over the saved login file", async () => {
  assert.equal(await loadUserbotSession("configured-session", "unused"), "configured-session");
});

test("loads and trims the session saved by the bot login flow", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "movi4u-session-"));
  const sessionFile = path.join(directory, "telegram-userbot.session");
  try {
    await writeFile(sessionFile, " saved-session \n", "utf8");
    assert.equal(await loadUserbotSession("", sessionFile), "saved-session");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("returns empty when no userbot session has been saved yet", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "movi4u-session-"));
  try {
    assert.equal(
      await loadUserbotSession("", path.join(directory, "missing-session")),
      "",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("encrypts sessions and rejects a different encryption key", () => {
  const encrypted = encryptUserbotSession("sensitive-session", "test-encryption-key");
  assert.notEqual(encrypted, "sensitive-session");
  assert.equal(decryptUserbotSession(encrypted, "test-encryption-key"), "sensitive-session");
  assert.throws(
    () => decryptUserbotSession(encrypted, "wrong-encryption-key"),
    /Could not decrypt the saved Telegram session/,
  );
});

test("loads the persistent encrypted session before the local backup", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "movi4u-session-"));
  const sessionFile = path.join(directory, "telegram-userbot.session");
  try {
    await writeFile(sessionFile, "stale-local-session", "utf8");
    const encryptedSession = encryptUserbotSession("persistent-session", "test-encryption-key");
    const session = await loadUserbotSession("", sessionFile, {
      load: async () => encryptedSession,
      secret: "test-encryption-key",
    });
    assert.equal(session, "persistent-session");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("migrates a local session to encrypted persistent storage", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "movi4u-session-"));
  const sessionFile = path.join(directory, "telegram-userbot.session");
  let storedSession = "";
  try {
    await writeFile(sessionFile, " local-session \n", "utf8");
    const session = await loadUserbotSession("", sessionFile, {
      load: async () => "",
      save: async (encrypted) => { storedSession = encrypted; },
      secret: "test-encryption-key",
    });
    assert.equal(session, "local-session");
    assert.equal(decryptUserbotSession(storedSession, "test-encryption-key"), "local-session");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
