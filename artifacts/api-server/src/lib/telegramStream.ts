import bigInt from "big-integer";
import { randomUUID } from "node:crypto";
import { Api, TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions/index.js";
import {
  deleteEncryptedUserbotSession,
  getEncryptedUserbotSession,
  renewTelegramUserbotSessionLease,
  releaseTelegramUserbotSessionLease,
  waitForTelegramUserbotSessionLease,
} from "@workspace/db/mongo";
import { decryptUserbotSession } from "@workspace/db/telegramSessionCrypto";

let userbotClientPromise: Promise<TelegramClient> | null = null;
let botClientPromise: Promise<TelegramClient> | null = null;
const telegramUserbotLeaseOwner = `api-${randomUUID()}`;
let telegramUserbotLeaseRenewInterval: NodeJS.Timeout | null = null;
let telegramUserbotLeaseHeld = false;

async function acquireTelegramUserbotLease() {
  await waitForTelegramUserbotSessionLease(telegramUserbotLeaseOwner, 45_000, 500);
  telegramUserbotLeaseHeld = true;
  telegramUserbotLeaseRenewInterval = setInterval(() => {
    void renewTelegramUserbotSessionLease(telegramUserbotLeaseOwner, 30_000).catch(() => undefined);
  }, 20_000);
  telegramUserbotLeaseRenewInterval.unref();
}

export async function releaseTelegramUserbotLease() {
  if (telegramUserbotLeaseRenewInterval) {
    clearInterval(telegramUserbotLeaseRenewInterval);
    telegramUserbotLeaseRenewInterval = null;
  }
  if (!telegramUserbotLeaseHeld) return;
  telegramUserbotLeaseHeld = false;
  await releaseTelegramUserbotSessionLease(telegramUserbotLeaseOwner).catch(() => undefined);
}

export function hasTelegramBotMtprotoCredentials(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const apiId = Number(env.TELEGRAM_API_ID);
  return Number.isSafeInteger(apiId) && apiId > 0 &&
    Boolean(env.TELEGRAM_API_HASH?.trim()) &&
    Boolean(env.TELEGRAM_BOT_TOKEN?.trim());
}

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
  const candidates = await resolveTelegramSessionCandidates({
    configuredSession,
    loadEncryptedSession,
    secret,
  });
  return candidates[0]?.session || "";
}

export async function resolveTelegramSessionCandidates({
  configuredSession = process.env.TELEGRAM_USERBOT_SESSION || "",
  loadEncryptedSession = getEncryptedUserbotSession,
  secret = process.env.TELEGRAM_SESSION_ENCRYPTION_KEY || process.env.AUTH_SESSION_SECRET || "",
}: {
  configuredSession?: string;
  loadEncryptedSession?: () => Promise<string>;
  secret?: string;
} = {}): Promise<Array<{ session: string; source: "configured" | "saved" }>> {
  const candidates: Array<{ session: string; source: "configured" | "saved" }> = [];
  if (configuredSession) candidates.push({ session: configuredSession, source: "configured" });

  let encryptedSession = "";
  try {
    encryptedSession = await loadEncryptedSession();
  } catch (error) {
    if (configuredSession) return candidates;
    throw error;
  }
  if (!encryptedSession) return candidates;
  if (!secret) {
    if (configuredSession) return candidates;
    throw new Error("Telegram session decryption secret is not configured.");
  }

  let savedSession = "";
  try {
    savedSession = decryptUserbotSession(encryptedSession, secret);
  } catch (error) {
    if (configuredSession) return candidates;
    throw error;
  }
  if (savedSession && !candidates.some((candidate) => candidate.session === savedSession)) {
    candidates.push({ session: savedSession, source: "saved" });
  }
  return candidates;
}

export function isTelegramAuthError(error: unknown): boolean {
  const value = error instanceof Error
    ? `${error.message} ${(error as Error & { errorMessage?: string }).errorMessage || ""}`
    : String(error || "");
  return /AUTH_KEY_UNREGISTERED|AUTH_KEY_DUPLICATED|AUTH_KEY_INVALID|AUTH_KEY_PERM_EMPTY|SESSION_REVOKED|USER_DEACTIVATED|SESSION_PASSWORD_NEEDED/i.test(value);
}

export function isTelegramDuplicateSessionError(error: unknown): boolean {
  const value = error instanceof Error
    ? `${error.message} ${(error as Error & { errorMessage?: string }).errorMessage || ""}`
    : String(error || "");
  return /AUTH_KEY_DUPLICATED/i.test(value);
}

export function isTelegramSessionInvalidError(error: unknown): boolean {
  const value = error instanceof Error
    ? `${error.message} ${(error as Error & { errorMessage?: string }).errorMessage || ""}`
    : String(error || "");
  return /AUTH_KEY_UNREGISTERED|AUTH_KEY_INVALID|AUTH_KEY_PERM_EMPTY|SESSION_REVOKED|USER_DEACTIVATED|SESSION_PASSWORD_NEEDED/i.test(value);
}

export async function getTelegramClient(authMode: "userbot" | "bot" = "userbot"): Promise<TelegramClient> {
  if (authMode === "bot") {
    if (!hasTelegramBotMtprotoCredentials()) {
      throw new Error("Telegram bot MTProto credentials are not configured.");
    }
    if (!botClientPromise) {
      botClientPromise = (async () => {
        const apiId = Number(process.env.TELEGRAM_API_ID);
        const apiHash = process.env.TELEGRAM_API_HASH || "";
        const botToken = process.env.TELEGRAM_BOT_TOKEN || "";
        const client = new TelegramClient(new StringSession(""), apiId, apiHash, {
          connectionRetries: 5,
          retryDelay: 1000,
        });
        await client.start({ botAuthToken: botToken });
        await client.getMe();
        // Load channel access hashes so private channel IDs from indexed sources can be resolved.
        await client.getDialogs({ limit: 1000 });
        return client;
      })().catch((error) => {
        botClientPromise = null;
        throw error;
      });
    }
    return botClientPromise;
  }

  if (process.env.ENABLE_TELEGRAM_STREAMING !== "true") {
    throw new Error("Telegram userbot streaming is disabled.");
  }
  if (!userbotClientPromise) {
    userbotClientPromise = (async () => {
      await acquireTelegramUserbotLease();
      const apiId = Number(process.env.TELEGRAM_API_ID);
      const apiHash = process.env.TELEGRAM_API_HASH || "";
      const candidates = await resolveTelegramSessionCandidates();
      if (!Number.isSafeInteger(apiId) || apiId <= 0 || !apiHash || !candidates.length) {
        throw new Error("Authorized Telegram API credentials and session are not configured.");
      }
      let lastError: unknown = null;
      let lastDuplicateError: unknown = null;
      for (let candidateIndex = 0; candidateIndex < candidates.length; candidateIndex++) {
        const candidate = candidates[candidateIndex];
        let duplicateAttempts = 0;
        while (true) {
          const client = new TelegramClient(new StringSession(candidate.session), apiId, apiHash, {
            connectionRetries: 5,
            retryDelay: 1000,
          });
          try {
            await client.connect();
            await client.getMe();
            return client;
          } catch (error) {
            lastError = error;
            if (isTelegramDuplicateSessionError(error)) {
              lastDuplicateError = error;
              await client.disconnect().catch(() => undefined);
              if (candidateIndex < candidates.length - 1) break;
              if (duplicateAttempts >= 12) break;
              duplicateAttempts += 1;
              await new Promise<void>((resolve) => setTimeout(resolve, 2000));
              continue;
            }
            if (!isTelegramSessionInvalidError(error)) throw error;
            lastDuplicateError = null;
            if (candidate.source === "saved") {
              await deleteEncryptedUserbotSession().catch(() => undefined);
            }
            break;
          }
        }
      }
      if (lastDuplicateError) {
        throw new Error(
          "Telegram session is already active in another Heroku process. Wait for deployment to finish, then retry.",
        );
      }
      const detail = lastError instanceof Error ? ` Last error: ${lastError.message}` : "";
      throw new Error(
        `Telegram userbot session is invalid or revoked. Re-login with /login or replace TELEGRAM_USERBOT_SESSION.${detail}`,
      );
    })().catch(async (error) => {
      await releaseTelegramUserbotLease();
      userbotClientPromise = null;
      throw error;
    });
  }
  return userbotClientPromise;
}

export async function getTelegramMessage(
  reference: TelegramMediaReference,
  authMode: "userbot" | "bot" = "userbot",
) {
  const client = await getTelegramClient(authMode);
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
