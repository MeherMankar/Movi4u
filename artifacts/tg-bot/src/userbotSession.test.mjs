import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  connectUserbotClient,
  createLazyUserbotClient,
  decryptUserbotSession,
  encryptUserbotSession,
  isDuplicateUserbotSessionError,
  loadUserbotSession,
} from "./userbotSession.mjs";

test("loads the indexer userbot client only when a job requests it", async () => {
  let connections = 0;
  const getClient = createLazyUserbotClient(async () => {
    connections++;
    return { connected: true };
  });

  assert.equal(connections, 0);
  const firstClient = await getClient();
  const secondClient = await getClient();

  assert.equal(connections, 1);
  assert.equal(firstClient, secondClient);
});

test("retries lazy userbot initialization after no session is available", async () => {
  let attempts = 0;
  const getClient = createLazyUserbotClient(async () => {
    attempts++;
    return attempts === 1 ? null : { connected: true };
  });

  assert.equal(await getClient(), null);
  assert.ok(await getClient());
  assert.equal(attempts, 2);
});

test("detects Telegram duplicate authorization-key errors", () => {
  assert.equal(isDuplicateUserbotSessionError("406 AUTH_KEY_DUPLICATED"), true);
  assert.equal(
    isDuplicateUserbotSessionError("Authorization key used from two different IP addresses simultaneously"),
    true,
  );
  assert.equal(isDuplicateUserbotSessionError("AUTH_KEY_UNREGISTERED"), false);
});

test("retries duplicate session startup without discarding the saved session", async () => {
  const delays = [];
  const retryEvents = [];
  let attempts = 0;
  let disconnects = 0;
  const client = await connectUserbotClient(() => {
    attempts++;
    return {
      async connect() {},
      async getMe() {
        if (attempts === 1) throw new Error("406 AUTH_KEY_DUPLICATED");
        return { id: 1 };
      },
      async disconnect() { disconnects++; },
    };
  }, {
    maxRetries: 2,
    sleep: async (delayMs) => delays.push(delayMs),
    onRetry: (event) => retryEvents.push(event),
  });

  assert.equal(attempts, 2);
  assert.deepEqual(delays, [30_000]);
  assert.equal(retryEvents[0].retries, 1);
  assert.ok(client);
  assert.equal(disconnects, 1);
});

test("does not retry non-duplicate Telegram connection errors", async () => {
  let attempts = 0;
  await assert.rejects(
    connectUserbotClient(() => {
      attempts++;
      return {
        async connect() { throw new Error("AUTH_KEY_UNREGISTERED"); },
        async disconnect() {},
      };
    }, { maxRetries: 5, sleep: async () => {} }),
    /AUTH_KEY_UNREGISTERED/,
  );
  assert.equal(attempts, 1);
});

test("configured session takes precedence over the saved login file", async () => {
  let startupWaited = false;
  assert.equal(
    await loadUserbotSession("configured-session", "unused", {
      waitForStartup: async () => { startupWaited = true; },
    }),
    "configured-session",
  );
  assert.equal(startupWaited, true);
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
