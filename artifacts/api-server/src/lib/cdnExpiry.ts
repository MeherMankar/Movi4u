/**
 * CDN link expiry utilities — shared across ingest, refresh, and playback.
 *
 * Many CDN links have a known expiry baked into the URL itself:
 *   - AWS-style signed URLs (R2, S3): X-Amz-Date + X-Amz-Expires params
 *   - multi2download.store / download.store: exp= param (Unix timestamp)
 *   - Some fuckingfast tokens embed an expiry via v= (not decodable server-side)
 *
 * parseCdnExpiresAt() extracts the expiry as a Date when it can be determined,
 * returning null for permanent or unknown-lifetime URLs.
 *
 * At save time, sources with a known expiry get a real expiresAt so:
 *   1. The player listing endpoints filter them out before the browser tries them.
 *   2. The isSignedUrlExpired() check in sources.ts correctly skips them in
 *      the fallback candidate loop.
 *   3. The browser never tries a URL that will 403/410 immediately.
 */

/**
 * Parse an AWS-style X-Amz-Date + X-Amz-Expires signed URL expiry.
 * Returns null if the params are absent or unparseable.
 */
function parseAmzExpiry(url: URL): Date | null {
  const date = url.searchParams.get("X-Amz-Date");
  const expires = url.searchParams.get("X-Amz-Expires");
  if (!date || !expires) return null;
  // X-Amz-Date format: 20261227T101312Z
  const issued = Date.parse(
    `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}` +
    `T${date.slice(9, 11)}:${date.slice(11, 13)}:${date.slice(13, 15)}Z`,
  );
  if (!Number.isFinite(issued)) return null;
  const expiresMs = issued + Number(expires) * 1000;
  return new Date(expiresMs);
}

/**
 * Parse an `exp=<unix-timestamp>` expiry (used by multi2download.store and similar).
 * Returns null if the param is absent or unparseable.
 */
function parseExpParam(url: URL): Date | null {
  const exp = url.searchParams.get("exp");
  if (!exp) return null;
  const ms = Number(exp) * 1000;
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return new Date(ms);
}

/**
 * Returns the expiry Date for a CDN URL if deterministic, otherwise null.
 *
 * Rules:
 * - `*.r2.cloudflarestorage.com` with X-Amz-Date + X-Amz-Expires → AWS signed URL
 * - `multi2download.store` / `download.store` with `exp=` → Unix timestamp
 * - `ts.fuckingfast.net` / `dl.fuckingfast.net` with `v=` → token expiry unknown
 *   server-side; use a conservative 2-hour window from now as a pessimistic guess
 *   (the actual TTL is typically ~1–2 hours from the bypass time).
 * - Everything else → null (permanent or unknown)
 */
export function parseCdnExpiresAt(rawUrl: string): Date | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase();

  // AWS-style signed URLs: R2 private buckets, S3
  if (host.endsWith(".r2.cloudflarestorage.com") || host.endsWith(".s3.amazonaws.com")) {
    return parseAmzExpiry(url);
  }

  // multi2download.store and similar (exp= Unix timestamp)
  if (host.endsWith("multi2download.store") || host.endsWith("download.store")) {
    return parseExpParam(url);
  }

  // fuckingfast CDN — tokens expire in ~1 hour; treat as 90 min from now
  // We can't decode the actual expiry but we know it's short-lived.
  if (host === "ts.fuckingfast.net" || host === "dl.fuckingfast.net") {
    return new Date(Date.now() + 90 * 60 * 1000);
  }

  return null;
}

/**
 * Returns true if the URL has a known expiry that is already in the past.
 * Used to skip probing dead links in the fallback candidate loop.
 */
export function isCdnUrlExpired(rawUrl: string): boolean {
  const expiry = parseCdnExpiresAt(rawUrl);
  if (!expiry) return false;
  return expiry.getTime() <= Date.now();
}
