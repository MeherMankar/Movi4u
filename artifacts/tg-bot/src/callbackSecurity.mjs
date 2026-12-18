import { createHmac, timingSafeEqual } from "node:crypto";

const SIGNATURE_LENGTH = 22;

export function callbackSigningSecret(botToken) {
  if (process.env.CALLBACK_SIGNING_SECRET) return String(process.env.CALLBACK_SIGNING_SECRET);
  if (process.env.NODE_ENV === "production") return "";
  return String(botToken || process.env.TELEGRAM_BOT_TOKEN || "");
}

export function signCallbackPayload(payload, { botToken, chatId, userId } = {}) {
  const secret = callbackSigningSecret(botToken);
  if (!secret) throw new Error("Callback signing secret is not configured.");
  const context = `${payload}|${String(chatId)}|${String(userId)}`;
  const signature = createHmac("sha256", secret).update(context).digest("base64url").slice(0, SIGNATURE_LENGTH);
  return `${payload}.${signature}`;
}

export function verifyCallbackPayload(token, payload, { botToken, chatId, userId } = {}) {
  const secret = callbackSigningSecret(botToken);
  if (!secret || typeof token !== "string") return false;
  const expected = signCallbackPayload(payload, { botToken: secret, chatId, userId }).split(".").at(-1);
  const received = token.split(".").at(-1);
  if (!received || received.length !== expected.length) return false;
  const a = Buffer.from(received, "base64url");
  const b = Buffer.from(expected, "base64url");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function makeSignedCallback(prefix, payload, context) {
  return `${prefix}_${signCallbackPayload(payload, context)}`;
}

export function parseSignedCallback(data, prefix) {
  if (typeof data !== "string" || !data.startsWith(`${prefix}_`)) return null;
  const token = data.slice(prefix.length + 1);
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  return { payload: token.slice(0, dot), token };
}
