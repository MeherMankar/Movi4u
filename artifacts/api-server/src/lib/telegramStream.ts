import bigInt from "big-integer";
import { Api, TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions/index.js";
import { getEncryptedUserbotSession } from "@workspace/db/mongo";
import { decryptUserbotSession } from "@workspace/db/telegramSessionCrypto";

let clientPromise: Promise<TelegramClient> | null = null;

export interface TelegramMediaReference {
  chatId: string;
  messageId: number;
}

export function parseTelegramReference(sourceId: string): TelegramMediaReference | null {
  let decodedSourceId: string;
  try {
    decodedSourceId = decodeURIComponent(sourceId);
  } catch {
    return null;
  }
  const match = /^telegram:channel:(-100\d+):(\d+)$/.exec(decodedSourceId);
  if (!match) return null;
  const messageId = Number(match[2]);
  if (!Number.isSafeInteger(messageId) || messageId <= 0) return null;
  return { chatId: match[1], messageId };
}

export function telegramPostUrl(sourceId: string): string | null {
  const reference = parseTelegramReference(sourceId);
  if (!reference) return null;
  return `https://t.me/c/${reference.chatId.slice(4)}/${reference.messageId}`;
}

export function telegramExternalUrl(sourceReference: string): string | null {
  const postUrl = telegramPostUrl(sourceReference);
  if (postUrl) return postUrl;

  try {
    const url = new URL(sourceReference);
    if (!["t.me", "telegram.me", "telegram.dog"].includes(url.hostname.toLowerCase())) return null;
    if (!["http:", "https:"].includes(url.protocol)) return null;
    url.protocol = "https:";
    return url.toString();
  } catch {
    return null;
  }
}

export async function resolveTelegramSession({
  configuredSession = process.env.TELEGRAM_USERBOT_SESSION || "",
  loadEncryptedSession = getEncryptedUserbotSession,
  secret = process.env.TELEGRAM_SESSION_ENCRYPTION_KEY || process.env.AUTH_SESSION_SECRET || "",
}: {
  configuredSession?: string;
  loadEncryptedSession?: () => Promise<string>;
  secret?: string;
} = {}): Promise<string> {
  if (configuredSession) return configuredSession;
  const encryptedSession = await loadEncryptedSession();
  if (!encryptedSession) return "";
  if (!secret) {
    throw new Error("Telegram session decryption secret is not configured.");
  }
  return decryptUserbotSession(encryptedSession, secret);
}

export async function getTelegramClient(): Promise<TelegramClient> {
  if (process.env.ENABLE_TELEGRAM_STREAMING !== "true") {
    throw new Error("Telegram streaming is disabled.");
  }
  if (!clientPromise) {
    clientPromise = (async () => {
      const apiId = Number(process.env.TELEGRAM_API_ID);
      const apiHash = process.env.TELEGRAM_API_HASH || "";
      const session = await resolveTelegramSession();
      if (!Number.isSafeInteger(apiId) || apiId <= 0 || !apiHash || !session) {
        throw new Error("Authorized Telegram API credentials and session are not configured.");
      }
      const client = new TelegramClient(new StringSession(session), apiId, apiHash, {
        connectionRetries: 5,
        retryDelay: 1000,
      });
      await client.connect();
      await client.getMe();
      return client;
    })().catch((error) => {
      clientPromise = null;
      throw error;
    });
  }
  return clientPromise;
}

export async function getTelegramMessage(reference: TelegramMediaReference) {
  const client = await getTelegramClient();
  const entity = await client.getEntity(reference.chatId);
  const messages = await client.getMessages(entity, { ids: [reference.messageId] });
  const message = messages[0];
  const media = message?.media;
  if (!message || !(media instanceof Api.MessageMediaDocument)) {
    throw new Error("The Telegram post does not contain a supported document.");
  }
  const document = media.document;
  if (!(document instanceof Api.Document)) {
    throw new Error("Telegram did not return a supported media document.");
  }
  const size = Number(document.size);
  if (!Number.isSafeInteger(size) || size <= 0) {
    throw new Error("Telegram did not provide a valid media size.");
  }
  return { client, entity, message, document, size };
}
