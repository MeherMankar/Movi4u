/**
 * Direct-to-browser playback support.
 *
 * Probes a resolved CDN URL to determine whether the browser can fetch
 * media bytes directly — bypassing the Render proxy entirely.
 *
 * Requirements for direct play:
 *   1. Host is on the ALLOWED_CDN_HOSTS allowlist (no credential exposure)
 *   2. The CDN permits the Movi4u origin through CORS
 *   3. Content-Type is a browser-playable video or application/octet-stream
 *
 * When all requirements pass the caller receives { eligible: true, url, mimeType, supportsRange }.
 * Any failure returns { eligible: false, reason }.
 * The probe result is cached per URL for 5 minutes to avoid repeated HEAD requests.
 */

import { fetchPinnedPublicUrl } from "./sourceAdapters";

// ── Allowed CDN hostname patterns ──────────────────────────────────────────────
// Only known public media hosts are allowed for direct play. Private infra,
// auth-gated CDNs, and page-redirect hosts are intentionally excluded.
// ── CDN hosts that are confirmed to send CORS: * without needing a probe ──────
// These hosts were verified live (Dec 2026): pixeldrain CDN and dzhq-bypass CDN
// always return Access-Control-Allow-Origin: * regardless of the request Origin.
// Skip the CORS probe for these — just check status and content-type.
const CORS_WILDCARD_HOSTS: Array<RegExp> = [
  /^cdn\d*\.pixeldrain\./,
  /^(?:dl|gofile)\.dzhq-bypass\.cv$/,
];

function isConfirmedCorsWildcard(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return CORS_WILDCARD_HOSTS.some((p) => p.test(h));
}

const ALLOWED_CDN_PATTERNS: Array<string | RegExp> = [
  // Cloudflare R2 public buckets only (pub-<hex>.r2.dev) — NOT private .r2.cloudflarestorage.com buckets.
  // Private R2 signed URLs always 403 from the browser (no CORS, bucket-level block).
  // The proxy stream (directStream.ts) handles those fine server-side.
  /\.r2\.dev$/,
  /^pub-[a-f0-9]+\.r2\.dev$/,
  // Cloudflare Workers CDN
  /\.workers\.dev$/,
  // Pixeldrain CDN (not the page host) — sends CORS: * and correct content-type (confirmed)
  /^cdn\d*\.pixeldrain\./,
  // Fuckingfast CDN — tokens expire ~1h but are valid when fresh; CORS check needed
  /^(?:ts\.|dl\.)?fuckingfast\.net$/,
  // Buzzheavier CDN stream subdomain
  /^ts\.buzzheavier\.com$/,
  // dzhq-bypass CDN (confirmed CORS: *, streams correctly)
  /^(?:dl|gofile)\.dzhq-bypass\.cv$/,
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

function isBrowserPlayableMime(contentType: string | null): boolean {
  if (!contentType) return true; // unknown — let the browser decide
  const ct = contentType.split(";")[0].trim().toLowerCase();
  return (
    ct.startsWith("video/") ||
    ct === "application/octet-stream" ||
    ct === "binary/octet-stream"
  );
}

export function hasBrowserCorsAccess(
  response: Pick<globalThis.Response, "ok" | "status" | "headers">,
  appOrigin: string,
): boolean {
  const allowedOrigin = response.headers.get("access-control-allow-origin");
  return allowedOrigin === "*" || Boolean(appOrigin && allowedOrigin === appOrigin);
}

export function isBrowserDirectPlayResponse(
  response: Pick<globalThis.Response, "ok" | "status" | "headers">,
  appOrigin: string,
): boolean {
  return (response.ok || response.status === 206) &&
    isBrowserPlayableMime(response.headers.get("content-type")) &&
    hasBrowserCorsAccess(response, appOrigin);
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
  opts: { noCache?: boolean; timeoutMs?: number; signal?: AbortSignal } = {},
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
  const cacheKey = `${appOrigin}\n${resolvedUrl}`;
  if (!opts.noCache) {
    const cached = probeCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.result;
  }

  // HEAD probe
  let res: globalThis.Response;
  try {
    res = await fetchPinnedPublicUrl(resolvedUrl, {
      method: "HEAD",
      signal: opts.signal
        ? AbortSignal.any([opts.signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs),
      headers: appOrigin ? { Origin: appOrigin } : {},
    });
  } catch (err) {
    if (err instanceof Error && /private|resolve|DNS/i.test(err.message)) {
      const result: DirectPlayRejection = { eligible: false, reason: "private network destination" };
      probeCache.set(cacheKey, { result, expiresAt: Date.now() + 60_000 });
      return result;
    }
    // Fall back to GET probe on network error
    try {
      res = await fetchPinnedPublicUrl(resolvedUrl, {
        method: "GET",
        signal: opts.signal
          ? AbortSignal.any([opts.signal, AbortSignal.timeout(timeoutMs)])
          : AbortSignal.timeout(timeoutMs),
        headers: {
          Range: "bytes=0-0",
          ...(appOrigin ? { Origin: appOrigin } : {}),
        },
      });
      await res.body?.cancel();
    } catch (err) {
      return { eligible: false, reason: `probe failed: ${(err as Error).message}` };
    }
  }

  if (!isBrowserDirectPlayResponse(res, appOrigin)) {
    // For confirmed CORS-wildcard hosts, treat a successful response as CORS-OK
    // even if the probe didn't send/receive Origin (some CDNs only send ACAO on GET).
    const isCorsWildcard = isConfirmedCorsWildcard(url.hostname);
    const responseOk = (res.ok || res.status === 206) &&
      isBrowserPlayableMime(res.headers.get("content-type"));
    if (!isCorsWildcard || !responseOk) {
      const reason = !res.ok && res.status !== 206
        ? `probe returned HTTP ${res.status}`
        : !isBrowserPlayableMime(res.headers.get("content-type"))
        ? `non-video content-type: ${res.headers.get("content-type") || "unknown"}`
        : "CORS not permitted";
      const result: DirectPlayRejection = { eligible: false, reason };
      if (reason === "CORS not permitted") {
        probeCache.set(cacheKey, { result, expiresAt: Date.now() + 300_000 });
      }
      return result;
    }
  }

  // Byte-range check
  const acceptRanges = res.headers.get("accept-ranges")?.toLowerCase();
  const supportsRange = acceptRanges === "bytes" || res.status === 206;

  // Content-type check
  const contentType = res.headers.get("content-type")?.split(";")[0].trim() ?? null;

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
