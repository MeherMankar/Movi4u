import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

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
