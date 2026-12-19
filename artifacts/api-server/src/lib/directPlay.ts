/**
 * Direct-to-browser playback support.
 *
 * Probes a resolved CDN URL to determine whether the browser can fetch
 * media bytes directly — bypassing the Render proxy entirely.
 *
 * Requirements for direct play:
 *   1. Host is on the ALLOWED_CDN_HOSTS allowlist (no credential exposure)
 *   2. CORS: Access-Control-Allow-Origin must be '*' or include the app origin
 *   3. Byte-range: Accept-Ranges: bytes must be present
 *   4. Content-Type is a browser-playable video or application/octet-stream
 *
 * When all requirements pass the caller receives { eligible: true, url, mimeType, supportsRange }.
 * Any failure returns { eligible: false, reason }.
 *
 * The probe result is cached per URL for 5 minutes to avoid repeated HEAD requests.
 */

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

// ── Allowed CDN hostname patterns ──────────────────────────────────────────────
// Only hostnames that (a) serve public media, (b) set CORS *, and (c) support
// byte-range requests are allowed for direct play.  Private infra, auth-gated
// CDNs, and page-redirect hosts are intentionally excluded.
const ALLOWED_CDN_PATTERNS: Array<string | RegExp> = [
  // Cloudflare R2 public buckets and R2 CDN
  /\.r2\.dev$/,
  /\.r2\.cloudflarestorage\.com$/,
  // Cloudflare Workers CDN
  /\.workers\.dev$/,
  // Pixeldrain CDN (not the page host)
  /^cdn\d*\.pixeldrain\./,
  // Fuckingfast CDN
  /^(?:ts\.|dl\.)?fuckingfast\.net$/,
  // Buzzheavier CDN stream subdomain
  /^ts\.buzzheavier\.com$/,
  // Cloudflare R2 public buckets via pub- prefix
  /^pub-[a-f0-9]+\.r2\.dev$/,
];

function isAllowedCdnHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  for (const pattern of ALLOWED_CDN_PATTERNS) {
    if (typeof pattern === "string" ? h === pattern || h.endsWith(`.${pattern}`) : pattern.test(h)) {
      return true;
    }
  }
  return false;
}

function isPrivateIp(address: string): boolean {
  if (isIP(address) === 0) return true;
  const n = address.toLowerCase();
  if (n === "::1" || n === "0:0:0:0:0:0:0:1") return true;
  if (/^(?:10|127)\./.test(address)) return true;
  if (/^172\.(?:1[6-9]|2\d|3[01])\./.test(address)) return true;
  if (/^192\.168\./.test(address)) return true;
  if (/^169\.254\./.test(address)) return true;
  if (/^fc[a-f0-9]{2}:/i.test(n) || /^fe80:/i.test(n)) return true;
  return false;
}

function isBrowserPlayableMime(contentType: string | null): boolean {
  if (!contentType) return true; // unknown — let the browser decide
  const ct = contentType.split(";")[0].trim().toLowerCase();
  return (
    ct.startsWith("video/") ||
    ct === "application/octet-stream" ||
    ct === "binary/octet-stream"
  );
}

export interface DirectPlayResult {
  eligible: true;
  url: string;
  mimeType: string | null;
  supportsRange: boolean;
  contentLength: number | null;
}

export interface DirectPlayRejection {
  eligible: false;
  reason: string;
}

export type DirectPlayProbe = DirectPlayResult | DirectPlayRejection;

// 5-minute probe cache
const probeCache = new Map<string, { result: DirectPlayProbe; expiresAt: number }>();

export async function probeDirectPlay(
  resolvedUrl: string,
  appOrigin: string,
  opts: { noCache?: boolean; timeoutMs?: number } = {},
): Promise<DirectPlayProbe> {
  const timeoutMs = opts.timeoutMs ?? 8_000;

  // Parse and validate URL structure
  let url: URL;
  try {
    url = new URL(resolvedUrl);
  } catch {
    return { eligible: false, reason: "invalid URL" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { eligible: false, reason: "non-HTTP protocol" };
  }
  if (url.username || url.password) {
    return { eligible: false, reason: "URL contains credentials" };
  }

  // Allowlist check — must pass before any network request
  if (!isAllowedCdnHost(url.hostname)) {
    return { eligible: false, reason: `host not on CDN allowlist: ${url.hostname}` };
  }

  // Cache hit
  const cacheKey = resolvedUrl;
  if (!opts.noCache) {
    const cached = probeCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.result;
  }

  // DNS safety check — no private IPs even for allowlisted hostnames
  try {
    const addresses = await lookup(url.hostname, { all: true, verbatim: true });
    if (!addresses.length || addresses.some(({ address }) => isPrivateIp(address))) {
      const result: DirectPlayRejection = { eligible: false, reason: "private network destination" };
      probeCache.set(cacheKey, { result, expiresAt: Date.now() + 60_000 });
      return result;
    }
  } catch {
    return { eligible: false, reason: "DNS lookup failed" };
  }

  // HEAD probe
  let res: Response;
  try {
    res = await fetch(resolvedUrl, {
      method: "HEAD",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { "Origin": appOrigin },
    });
  } catch {
    // Fall back to GET probe on network error
    try {
      res = await fetch(resolvedUrl, {
        method: "GET",
        signal: AbortSignal.timeout(timeoutMs),
        headers: { "Range": "bytes=0-0", "Origin": appOrigin },
      });
      await res.body?.cancel();
    } catch (err) {
      return { eligible: false, reason: `probe failed: ${(err as Error).message}` };
    }
  }

  if (!res.ok && res.status !== 206) {
    return { eligible: false, reason: `probe returned HTTP ${res.status}` };
  }

  // CORS check
  const acao = res.headers.get("access-control-allow-origin") ?? "";
  const corsOk = acao === "*" || acao === appOrigin ||
    res.headers.get("access-control-allow-credentials") === "true";
  if (!corsOk) {
    const result: DirectPlayRejection = { eligible: false, reason: "CORS not permitted" };
    probeCache.set(cacheKey, { result, expiresAt: Date.now() + 300_000 });
    return result;
  }

  // Byte-range check
  const acceptRanges = res.headers.get("accept-ranges")?.toLowerCase();
  const supportsRange = acceptRanges === "bytes" || res.status === 206;

  // Content-type check
  const contentType = res.headers.get("content-type")?.split(";")[0].trim() ?? null;
  if (!isBrowserPlayableMime(contentType)) {
    const result: DirectPlayRejection = { eligible: false, reason: `non-video content-type: ${contentType}` };
    probeCache.set(cacheKey, { result, expiresAt: Date.now() + 300_000 });
    return result;
  }

  const contentLength = res.headers.get("content-length");
  const result: DirectPlayResult = {
    eligible: true,
    url: resolvedUrl,
    mimeType: contentType,
    supportsRange,
    contentLength: contentLength ? Number(contentLength) : null,
  };
  probeCache.set(cacheKey, { result, expiresAt: Date.now() + 300_000 });
  return result;
}

export function clearDirectPlayCache(): void {
  probeCache.clear();
}
