import { readFile } from "node:fs/promises";
import {
  decryptUserbotSession,
  encryptUserbotSession,
} from "@workspace/db/telegramSessionCrypto";

export { decryptUserbotSession, encryptUserbotSession };

export function isDuplicateUserbotSessionError(error) {
  const message = String(error?.errorMessage || error?.message || error).toLowerCase();
  return message.includes("auth_key_duplicated") ||
    (message.includes("authorization key") &&
      (message.includes("two different ip") ||
        message.includes("ip addresses") ||
        message.includes("simultaneously")));
}

export function createLazyUserbotClient(connectClient) {
  let clientPromise;
  return async function getClient() {
    if (!clientPromise) {
      clientPromise = Promise.resolve()
        .then(connectClient)
        .catch((error) => {
          clientPromise = undefined;
          throw error;
        });
    }
    const client = await clientPromise;
    if (!client) clientPromise = undefined;
    return client;
  };
}

export async function connectUserbotClient(createClient, {
  maxRetries = 0,
  initialRetryDelayMs = 30_000,
  maxRetryDelayMs = 300_000,
  shouldStop = () => false,
  onRetry = () => {},
  sleep = (delayMs) => new Promise((resolve) => setTimeout(resolve, delayMs)),
} = {}) {
  let retries = 0;
  let retryDelayMs = initialRetryDelayMs;

  while (!shouldStop()) {
    const client = createClient();
    try {
      await client.connect();
      await client.getMe();
      return client;
    } catch (error) {
      await client.disconnect().catch((disconnectError) => {
        console.warn("[userbot connection cleanup]", disconnectError?.message || disconnectError);
      });
      if (!isDuplicateUserbotSessionError(error) || retries >= maxRetries) throw error;

      retries++;
      onRetry({ retries, delayMs: retryDelayMs, error });
      await sleep(retryDelayMs);
      retryDelayMs = Math.min(retryDelayMs * 2, maxRetryDelayMs);
    }
  }

  return null;
}

export async function persistUserbotSession(session, persistence) {
  if (typeof persistence?.save !== "function") {
    throw new Error("Encrypted Telegram session storage is unavailable.");
  }
  await persistence.save(encryptUserbotSession(session, persistence.secret));
}

export async function loadUserbotSession(configuredSession, sessionFile, persistence) {
  await persistence?.waitForStartup?.();
  if (configuredSession) return configuredSession;
  if (typeof persistence?.load === "function") {
    const encryptedSession = await persistence.load();
    if (encryptedSession) return decryptUserbotSession(encryptedSession, persistence.secret);
  }
  let session;
  try {
    session = (await readFile(sessionFile, "utf8")).trim();
  } catch (error) {
    if (error?.code === "ENOENT") return "";
    throw error;
  }
  if (session && typeof persistence?.save === "function") {
    await persistUserbotSession(session, persistence);
  }
  return session;
}
