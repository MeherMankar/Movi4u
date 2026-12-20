import { readFile } from "node:fs/promises";
import {
  decryptUserbotSession,
  encryptUserbotSession,
} from "@workspace/db/telegramSessionCrypto";

export { decryptUserbotSession, encryptUserbotSession };

export async function persistUserbotSession(session, persistence) {
  if (typeof persistence?.save !== "function") {
    throw new Error("Encrypted Telegram session storage is unavailable.");
  }
  await persistence.save(encryptUserbotSession(session, persistence.secret));
}

export async function loadUserbotSession(configuredSession, sessionFile, persistence) {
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
