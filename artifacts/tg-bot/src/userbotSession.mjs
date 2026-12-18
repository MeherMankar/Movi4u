import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";

function encryptionKey(secret = process.env.TELEGRAM_SESSION_ENCRYPTION_KEY || process.env.AUTH_SESSION_SECRET) {
  if (!secret) {
    throw new Error("Set TELEGRAM_SESSION_ENCRYPTION_KEY or AUTH_SESSION_SECRET to persist the userbot session securely.");
  }
  return createHash("sha256")
    .update("movi4u:telegram-userbot-session:v1\0")
    .update(secret)
    .digest();
}

export function encryptUserbotSession(session, secret) {
  if (!session) throw new Error("Cannot persist an empty Telegram userbot session.");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(secret), iv);
  const ciphertext = Buffer.concat([cipher.update(session, "utf8"), cipher.final()]);
  return JSON.stringify({
    version: 1,
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  });
}

export function decryptUserbotSession(encryptedSession, secret) {
  let record;
  try {
    record = JSON.parse(encryptedSession);
  } catch (error) {
    throw new Error("Stored Telegram userbot session has an invalid encrypted format.", { cause: error });
  }
  if (
    record?.version !== 1 ||
    typeof record.iv !== "string" ||
    typeof record.tag !== "string" ||
    typeof record.ciphertext !== "string"
  ) {
    throw new Error("Stored Telegram userbot session has an unsupported encrypted format.");
  }

  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      encryptionKey(secret),
      Buffer.from(record.iv, "base64"),
    );
    decipher.setAuthTag(Buffer.from(record.tag, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(record.ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
  } catch (error) {
    throw new Error(
      "Could not decrypt the saved Telegram session. Check that TELEGRAM_SESSION_ENCRYPTION_KEY has not changed.",
      { cause: error },
    );
  }
}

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
