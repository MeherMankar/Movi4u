import { createHmac, timingSafeEqual, randomBytes } from "node:crypto";

export interface PlaybackClaims {
  mediaId: string;
  sourceId: string;
  userId: string;
  expiresAt: number;
  nonce: string;
  purpose?: "playback" | "download";
}

const MIN_PLAYBACK_SESSION_TTL_SECONDS = 6 * 60 * 60;

export function getPlaybackSessionTtlSeconds(): number {
  const configured = Number(process.env.PLAYBACK_SESSION_TTL_SECONDS);
  return Number.isSafeInteger(configured) && configured > 0
    ? Math.max(configured, MIN_PLAYBACK_SESSION_TTL_SECONDS)
    : MIN_PLAYBACK_SESSION_TTL_SECONDS;
}

function secret() {
  const value = process.env.MEDIA_STREAM_SECRET;
  if (!value || value.length < 32) throw new Error("MEDIA_STREAM_SECRET must contain at least 32 characters.");
  return value;
}

function encode(value: string) {
  return Buffer.from(value).toString("base64url");
}

function sign(payload: string) {
  return createHmac("sha256", secret()).update(payload).digest("base64url");
}

export function createPlaybackToken(
  mediaId: string,
  sourceId: string,
  userId: string,
  ttlSeconds = getPlaybackSessionTtlSeconds(),
  purpose: "playback" | "download" = "playback",
) {
  const claims: PlaybackClaims = {
    mediaId,
    sourceId,
    userId,
    expiresAt: Date.now() + ttlSeconds * 1000,
    nonce: randomBytes(16).toString("base64url"),
    purpose,
  };
  const payload = encode(JSON.stringify(claims));
  const signature = sign(payload);
  return `${payload}.${signature}`;
}

export function verifyPlaybackToken(
  token: string,
  expectedMediaId?: string,
  expectedSourceId?: string,
  expectedPurpose?: "playback" | "download",
) {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, signature] = parts;
  const actual = Buffer.from(signature);
  const expected = Buffer.from(sign(payload));
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;

  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as PlaybackClaims;
    if (!Number.isSafeInteger(claims.expiresAt) || claims.expiresAt <= Date.now()) return null;
    if (expectedMediaId && claims.mediaId !== expectedMediaId) return null;
    if (expectedSourceId && claims.sourceId !== expectedSourceId) return null;
    if (expectedPurpose && (claims.purpose ?? "playback") !== expectedPurpose) return null;
    if (!claims.userId || !claims.mediaId || !claims.sourceId || !claims.nonce) return null;
    return claims;
  } catch {
    return null;
  }
}
