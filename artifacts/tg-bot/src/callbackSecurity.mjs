import { createHmac, timingSafeEqual } from "node:crypto";

const SIGNATURE_LENGTH = 32;

export function callbackSigningSecret(botToken) {
  return String(botToken || process.env.CALLBACK_SIGNING_SECRET || process.env.TELEGRAM_BOT_TOKEN || "");
}

export function signCallbackPayload(payload, { botToken, chatId, userId } = {}) {
  const secret = callbackSigningSecret(botToken);
  if (!secret) throw new Error("Callback signing secret is not configured.");
  const context = `${payload}|${String(chatId)}|${String(userId)}`;
  const signature = createHmac("sha256", secret).update(context).digest("hex").slice(0, SIGNATURE_LENGTH);
  return `${payload}.${signature}`;
}

export function verifyCallbackPayload(token, payload, { botToken, chatId, userId } = {}) {
  const secret = callbackSigningSecret(botToken);
  if (!secret || typeof token !== "string") return false;
  const expected = signCallbackPayload(payload, { botToken: secret, chatId, userId }).split(".").at(-1);
  const received = token.split(".").at(-1);
  if (!received || received.length !== expected.length) return false;
  const a = Buffer.from(received, "hex");
  const b = Buffer.from(expected, "hex");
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
