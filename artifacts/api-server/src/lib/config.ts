import { z } from "zod";

const integerSchema = (minimum: number, maximum: number) =>
  z.string().optional().transform((value, context) => {
    if (value === undefined) return undefined;
    if (!/^\d+$/.test(value)) {
      context.addIssue({ code: "custom", message: "Must be an integer." });
      return z.NEVER;
    }
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < minimum || number > maximum) {
      context.addIssue({ code: "custom", message: `Must be between ${minimum} and ${maximum}.` });
      return z.NEVER;
    }
    return number;
  });

export function validateProductionConfig() {
  const production = process.env.NODE_ENV === "production";
  const deploymentEnvironment = process.env.DEPLOYMENT_ENV || (production ? "production" : "development");
  if (!["development", "staging", "production", "test"].includes(deploymentEnvironment)) {
    throw new Error("DEPLOYMENT_ENV must be development, staging, production, or test.");
  }
  if (!process.env.PUBLIC_APP_URL && process.env.RENDER_EXTERNAL_URL) {
    process.env.PUBLIC_APP_URL = process.env.RENDER_EXTERNAL_URL;
  }
  if (!process.env.MONGO_URI) throw new Error("MONGO_URI is required.");
  if ((deploymentEnvironment === "staging" || deploymentEnvironment === "production") && !process.env.MONGO_DB_NAME) {
    throw new Error(`MONGO_DB_NAME is required for ${deploymentEnvironment}.`);
  }
  if (deploymentEnvironment === "development" && !process.env.MONGO_DB_NAME) {
    process.env.MONGO_DB_NAME = "movi4u";
  }

  validateCorsOrigins(process.env.PUBLIC_APP_URL, deploymentEnvironment);

  const numeric = z.object({
    PORT: integerSchema(1, 65535),
    SOURCE_CHECK_TIMEOUT_MS: integerSchema(100, 120000).optional(),
    MAX_CONCURRENT_STREAMS: integerSchema(1, 100).optional(),
    SESSION_TTL_SECONDS: integerSchema(300, 604800).optional(),
    LOGIN_RATE_LIMIT: integerSchema(1, 1000).optional(),
    LOGIN_RATE_WINDOW_MS: integerSchema(1000, 86400000).optional(),
    API_RATE_LIMIT: integerSchema(1, 10000).optional(),
    API_RATE_WINDOW_MS: integerSchema(1000, 86400000).optional(),
    PLAYBACK_RATE_LIMIT: integerSchema(1, 10000).optional(),
    PLAYBACK_RATE_WINDOW_MS: integerSchema(1000, 86400000).optional(),
    STREAM_RATE_LIMIT: integerSchema(1, 10000).optional(),
    STREAM_RATE_WINDOW_MS: integerSchema(1000, 86400000).optional(),
  }).parse({
    PORT: process.env.PORT,
    SOURCE_CHECK_TIMEOUT_MS: process.env.SOURCE_CHECK_TIMEOUT_MS,
    MAX_CONCURRENT_STREAMS: process.env.MAX_CONCURRENT_STREAMS,
    SESSION_TTL_SECONDS: process.env.SESSION_TTL_SECONDS,
    LOGIN_RATE_LIMIT: process.env.LOGIN_RATE_LIMIT,
    LOGIN_RATE_WINDOW_MS: process.env.LOGIN_RATE_WINDOW_MS,
    API_RATE_LIMIT: process.env.API_RATE_LIMIT,
    API_RATE_WINDOW_MS: process.env.API_RATE_WINDOW_MS,
    PLAYBACK_RATE_LIMIT: process.env.PLAYBACK_RATE_LIMIT,
    PLAYBACK_RATE_WINDOW_MS: process.env.PLAYBACK_RATE_WINDOW_MS,
    STREAM_RATE_LIMIT: process.env.STREAM_RATE_LIMIT,
    STREAM_RATE_WINDOW_MS: process.env.STREAM_RATE_WINDOW_MS,
  });

  if (production) {
    for (const name of ["AUTH_SESSION_SECRET", "MEDIA_STREAM_SECRET", "AUTH_OWNER_EMAIL", "AUTH_OWNER_PASSWORD_HASH"]) {
      if (!process.env[name]) throw new Error(`${name} is required in production.`);
    }
    if (process.env.AUTH_SESSION_SECRET!.length < 32) throw new Error("AUTH_SESSION_SECRET must contain at least 32 characters.");
    if (process.env.MEDIA_STREAM_SECRET!.length < 32) throw new Error("MEDIA_STREAM_SECRET must contain at least 32 characters.");
    if (!process.env.AUTH_OWNER_PASSWORD_HASH!.startsWith("$2")) throw new Error("AUTH_OWNER_PASSWORD_HASH must be a bcrypt hash.");
  }
  return numeric;
}

export function validateCorsOrigins(value: string | undefined, deploymentEnvironment = process.env.DEPLOYMENT_ENV || (process.env.NODE_ENV === "production" ? "production" : "development")) {
  if (deploymentEnvironment === "production" || deploymentEnvironment === "staging") {
    if (!value?.trim()) throw new Error(`PUBLIC_APP_URL is required for ${deploymentEnvironment}.`);
  }
  if (!value?.trim()) return [];
  const origins = value.split(",").map((origin) => origin.trim()).filter(Boolean);
  for (const origin of origins) {
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      throw new Error("PUBLIC_APP_URL contains a malformed origin.");
    }
    const normalizedOrigin = origin.endsWith("/") ? origin.slice(0, -1) : origin;
    if (!["http:", "https:"].includes(url.protocol) || url.origin !== normalizedOrigin || url.pathname !== "/" || url.search || url.hash) {
      throw new Error("PUBLIC_APP_URL must contain valid HTTP(S) origins without paths.");
    }
    if (deploymentEnvironment === "production" && url.protocol !== "https:") {
      throw new Error("PUBLIC_APP_URL production origins must use HTTPS.");
    }
  }
  return [...new Set(origins)];
}
