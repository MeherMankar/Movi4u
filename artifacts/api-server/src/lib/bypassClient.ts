import { cacheKeyFor, getCachedJson, setCachedJson, withBypassConcurrencyLimit } from "./redisCache";
import { getInlineScraper } from "./inlineScraper";

/**
 * Client for the N2-Bot Bypass API (api.betafiles.qzz.io).
 *
 * Endpoint: POST /bypass
 * Auth:     X-API-Key: bp_live_... (or Authorization: Bearer bp_live_...)
 *
 * Response shape:
 *   {
 *     success: true,
 *     service: "gdflix",
 *     title?: "Movie Name (2024)",       // page title — used for TMDB lookup
 *     data: {
 *       file_name?: string,
 *       file_size?: string,
 *       links: Array<{ url: string, name?: string, size?: string }>
 *     },
 *     execution_time: "1.23s"
 *   }
 */

export interface BypassLink {
  url: string;
  name?: string;
  fileName?: string;
  size?: string;
  quality?: string;
  sourcePageUrl?: string;
  sourceSite?: string;
  resolverPageUrl?: string;
  sourceGroupKey?: string;
  releaseSource?: string;
}

export interface BypassResult {
  success: true;
  service: string;
  title?: string;
  fileName?: string;
  fileSize?: string;
  links: BypassLink[];
  executionTime: string;
}

export interface BypassError {
  success: false;
  error: string;
  errorCode: string;
  service?: string;
}

export type BypassResponse = BypassResult | BypassError;

const BYPASS_API_BASE = (process.env.BYPASS_API_URL || "https://api.betafiles.qzz.io")
  .replace(/\/(?:api\/bypass|api\/bypass\/|bypass\/?)?$/, "")
  .replace(/\/$/, "");
const BYPASS_API_KEY = process.env.BYPASS_API_KEY ?? "";
const BYPASS_TIMEOUT_MS = Math.min(
  Math.max(Number(process.env.BYPASS_TIMEOUT_MS) || 20_000, 1_000),
  22_000,
);
const BYPASS_CIRCUIT_FAILURES = Math.max(2, Number(process.env.BYPASS_CIRCUIT_FAILURES ?? 3));
const BYPASS_CIRCUIT_COOLDOWN_MS = Math.max(1000, Number(process.env.BYPASS_CIRCUIT_COOLDOWN_MS ?? 30_000));
let bypassCircuitFailures = 0;
let bypassCircuitOpenUntil = 0;
const BYPASS_SERVICE_HOST_LABELS = new Set([
  // ── DDL / GDrive index sites ──────────────────────────────────────────────
  "akirabox",
  "appdrive",
  "bollyflix",
  "cinevood",
  "dotflix",
  "drivecloud",
  "drivehub",
  "drivenext",
  "driveseed",
  "drivefire",
  "dtflix",
  "eonmovies",
  "extraflix",
  "filebee",
  "filesdl",
  "filepress",
  "filmyfly",
  "filmyfiy",
  "filmycab",
  "fourkhdhub",
  "gdflix",
  "gdtot",
  "gdshare",
  "gcloud",
  "goflix",
  "hblinks",
  "hdhub4u",
  "hdstream4u",
  "hdwebmovies",
  "hindianimeszone",
  "hubcdn",
  "hubcloud",
  "hubdrive",
  "howblogs",
  "katdrive",
  "katlinks",
  "kayoanime",
  "linkshub",
  "multiup",
  "multiup2",
  "nexdrive",
  "multicloudlinks",
  "dudux",
  "drivehub",
  "oladrive",
  "pressbee",
  "sharer",
  "sharespark",
  "skymovieshd",
  "tendrive",
  "tmbcloud",
  "toonworld4all",
  "toxcloud",
  "vegamoviez",
  "vifix",
  "wildshare",
  "zdrive",
  "1tamilmv",
  "4khdhub",
  // ── File hosters ──────────────────────────────────────────────────────────
  "buzzheavier",
  "devuploads",
  "extralink",
  "fuckingfast",
  "gofile",
  "krakenfiles",
  "mediafire",
  "movies4u",
  "oladrive",
  "pixeldrain",
  "streamtape",
  "terabox",
  "transfer",
  "vikingfile",
  "vcloud",
  "wetransfer",
  "wildshare",
  "yandex",
  "yadi",
  "1fichier",
  "greenmotors",
]);

export function isSupportedBypassHostLabel(hostLabel: string): boolean {
  return BYPASS_SERVICE_HOST_LABELS.has(hostLabel.trim().toLowerCase());
}

function isSupportedBypassUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    ) return false;

    const labels = url.hostname.toLowerCase().replace(/\.$/, "").split(".");
    return labels.length >= 2 && isSupportedBypassHostLabel(labels[labels.length - 2]);
  } catch {
    return false;
  }

}

function isHttpUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

export function isBypassResolverUrl(rawUrl: string): boolean {
  return isSupportedBypassUrl(rawUrl);
}

/**
 * Normalises the raw `data.links` field, which varies by service:
 *   - Array of { url, name, size } objects  (most services)
 *   - Array of plain URL strings            (some shorteners)
 *   - A single URL string                   (rare)
 *   - Absent / null                         (shortener → further resolved)
 *
 * Also handles top-level `link` / `links` fields that some services emit
 * directly on the response root (extralink-style).
 */
function normaliseLinks(data: Record<string, unknown> | null | undefined, root: Record<string, unknown>): BypassLink[] {
  // Some services put the final URL(s) at the root level
  const rootLink =
    typeof root.link === "string" ? root.link :
    typeof root.url === "string" && root.url !== (root as Record<string, unknown>).input_url ? root.url as string :
    null;

  const rawLinks: unknown = data?.links ?? root.links ?? (rootLink ? [rootLink] : null);

  if (!rawLinks) return [];

  if (typeof rawLinks === "string") {
    return [{ url: rawLinks }];
  }

  if (Array.isArray(rawLinks)) {
    return rawLinks
      .map((item): BypassLink | null => {
        if (typeof item === "string") return { url: item };
        if (item && typeof item === "object") {
          const o = item as Record<string, unknown>;
          const url = typeof o.url === "string" ? o.url :
                      typeof o.link === "string" ? o.link : null;
          if (!url) return null;
          const fileName = typeof o.file_name === "string" ? o.file_name
            : typeof o.fileName === "string" ? o.fileName
            : typeof o.filename === "string" ? o.filename
            : undefined;
          return {
            url,
            name: typeof o.name === "string" ? o.name
              : typeof o.label === "string" ? o.label
              : fileName,
            fileName,
            size: typeof o.size === "string" ? o.size
              : typeof o.size === "number" && Number.isFinite(o.size) ? String(o.size)
              : typeof o.file_size === "string" ? o.file_size
              : typeof o.file_size === "number" && Number.isFinite(o.file_size) ? String(o.file_size)
              : undefined,
            quality: typeof o.quality === "string" ? o.quality
              : typeof o.resolution === "string" ? o.resolution
              : undefined,
          };
        }
        return null;
      })
      .filter((l): l is BypassLink => l !== null && Boolean(l.url));
  }

  return [];
}

// ── FZBypassBot fallback ──────────────────────────────────────────────────────
// When the primary bypass API (betafiles) is down, fall back to FZBypassBot's
// /bypass endpoint. Same response shape normalisation applies.

const FZ_API_BASE = (process.env.FZBYPASS_API_URL ?? "").replace(/\/$/, "");
const FZ_API_KEY = process.env.FZBYPASS_API_KEY ?? "";
const FZ_TIMEOUT_MS = Math.min(
  Math.max(Number(process.env.FZBYPASS_TIMEOUT_MS) || 45_000, 5_000),
  120_000,
);

export function fzBypassConfigured(): boolean {
  return Boolean(FZ_API_BASE && FZ_API_KEY);
}

async function bypassUrlViaFZBot(url: string, opts: BypassOptions = {}): Promise<BypassResponse> {
  if (!FZ_API_BASE || !FZ_API_KEY) {
    return { success: false, error: "FZBypassBot API not configured.", errorCode: "not_configured" };
  }

  // Build a timeout signal that does NOT hold the Node.js event loop open.
  // AbortSignal.timeout() uses a non-unref'd timer which keeps tests hanging.
  let callerSignal = opts.signal;
  // Check early so an already-aborted signal throws synchronously rather than
  // hanging in a fetch() that will never fire the abort event.
  if (callerSignal?.aborted) throw callerSignal.reason instanceof Error ? callerSignal.reason : new Error(String(callerSignal.reason ?? "Aborted"));
  let ownController: AbortController | undefined;
  let ownTimer: ReturnType<typeof setTimeout> | undefined;
  if (!callerSignal) {
    ownController = new AbortController();
    ownTimer = setTimeout(() => ownController!.abort(new Error("FZBypassBot request timed out.")), FZ_TIMEOUT_MS);
    if (typeof ownTimer.unref === "function") ownTimer.unref();
    callerSignal = ownController.signal;
  }

  const body = JSON.stringify({ url });
  let response: Response;
  try {
    response = await fetch(`${FZ_API_BASE}/bypass`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": FZ_API_KEY,
      },
      body,
      signal: callerSignal,
    });
  } catch (error) {
    throw new Error(`FZBypassBot unreachable: ${(error as Error).message}`);
  } finally {
    if (ownTimer !== undefined) clearTimeout(ownTimer);
  }

  const responseText = await response.text();
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(responseText) as Record<string, unknown>;
  } catch {
    throw new Error(`FZBypassBot returned non-JSON (HTTP ${response.status})`);
  }

  if (!response.ok || raw.ok !== true) {
    return {
      success: false,
      error: typeof raw.error === "string" ? raw.error : `HTTP ${response.status}`,
      errorCode: "fzbot_error",
    };
  }

  // FZBypassBot returns { ok: true, result: "..." } where result is either:
  //   a) Plain URL strings joined by newlines (shorteners, nexdrive)
  //   b) HTML with <a href="url"> tags (scrapers like drivehub, vegamoviez, extraflix)
  const resultRaw = typeof raw.result === "string" ? raw.result : "";

  // When fzbypass resolves a provider page (hubcloud, hubdrive, etc.) but cannot
  // find a final CDN URL, it returns ok:true with the provider URL repeated in an
  // <a href> and the text "No direct download links could be resolved".  Treat
  // this as a failure — returning those looping provider URLs causes infinite
  // bypass chains and always fails at max-depth anyway.
  if (resultRaw.includes("No direct download links could be resolved")) {
    return {
      success: false,
      error: "FZBypassBot could not resolve a direct download link from this provider.",
      errorCode: "fzbot_no_direct_link",
      service: "fzbypassbot",
    };
  }

  const urlSet = new Set<string>();
  const links: BypassLink[] = [];

  // Strategy 1: bare URLs on lines
  for (const line of resultRaw.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("http")) urlSet.add(trimmed);
  }

  // Strategy 2: href="..." in HTML output
  const hrefPattern = /<a\b[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let hm: RegExpExecArray | null;
  while ((hm = hrefPattern.exec(resultRaw)) !== null) {
    const url = hm[1];
    if (urlSet.has(url)) continue;
    urlSet.add(url);
    const preceding = resultRaw.slice(Math.max(0, hm.index - 500), hm.index);
    const boldLabels = [...preceding.matchAll(/<b\b[^>]*>([^<]{2,200})<\/b>/gi)];
    const boldLabel = boldLabels[boldLabels.length - 1]?.[1]?.replace(/&amp;/gi, "&").trim();
    const anchorLabel = hm[2]
      .replace(/<[^>]*>/g, " ")
      .replace(/&amp;/gi, "&")
      .replace(/\s+/g, " ")
      .trim();
    links.push({
      url,
      name: boldLabel || anchorLabel || undefined,
      quality: (boldLabel || anchorLabel).match(/\b(?:2160p|1440p|1080p|720p|480p|360p|4k)\b/i)?.[0],
    });
  }

  // Strategy 3: single URL as entire result
  if (urlSet.size === 0 && resultRaw.startsWith("http")) {
    urlSet.add(resultRaw.trim());
  }

  if (links.length === 0) {
    links.push(...[...urlSet].map((url) => ({ url })));
  }

  return {
    success: true,
    service: "fzbypassbot",
    title: undefined,
    fileName: undefined,
    fileSize: undefined,
    links,
    executionTime: "",
  };
}

/**
 * Sends a URL to the bypass API and returns structured results.
 * Falls back to FZBypassBot if the primary API is unavailable.
 */
interface BypassOptions {
  force?: boolean;
  signal?: AbortSignal;
}

async function _primaryBypass(url: string, opts: BypassOptions = {}): Promise<BypassResponse> {
  if (bypassCircuitOpenUntil > Date.now()) {
    throw new Error("Bypass API circuit is open temporarily.");
  }
  if (bypassCircuitOpenUntil > 0 && bypassCircuitOpenUntil <= Date.now()) {
    bypassCircuitOpenUntil = 0;
  }
  if (opts.signal?.aborted) throw opts.signal.reason instanceof Error ? opts.signal.reason : new Error(String(opts.signal.reason ?? "Aborted"));

  const body = JSON.stringify({ url, force: opts.force ?? false });

  let response: Response;
  try {
    response = await fetch(`${BYPASS_API_BASE}/bypass`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-Key": BYPASS_API_KEY,
      },
      body,
      signal: opts.signal ?? AbortSignal.timeout(BYPASS_TIMEOUT_MS),
    });
  } catch (error) {
    bypassCircuitFailures += 1;
    if (bypassCircuitFailures >= BYPASS_CIRCUIT_FAILURES) {
      bypassCircuitOpenUntil = Date.now() + BYPASS_CIRCUIT_COOLDOWN_MS;
    }
    throw error;
  }

  if (!response.ok && [429, 502, 503, 504].includes(response.status)) {
    bypassCircuitFailures += 1;
    if (bypassCircuitFailures >= BYPASS_CIRCUIT_FAILURES) {
      bypassCircuitOpenUntil = Date.now() + BYPASS_CIRCUIT_COOLDOWN_MS;
    }
    const detail = (await response.text()).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
    throw new Error(`Bypass API returned HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
  } else if (response.ok) {
    bypassCircuitFailures = 0;
  }

  const responseText = await response.text();
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(responseText) as Record<string, unknown>;
  } catch {
    const detail = responseText.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 240);
    throw new Error(`Bypass API returned non-JSON response (HTTP ${response.status})${detail ? `: ${detail}` : ""}.`);
  }

  if (!response.ok || raw.success === false || raw.ok === false) {
    return {
      success: false,
      error: typeof raw.error === "string" ? raw.error : `HTTP ${response.status}`,
      errorCode: typeof raw.error_code === "string" ? raw.error_code : "upstream_error",
      service: typeof raw.service === "string" ? raw.service : undefined,
    };
  }

  const data = (raw.data && typeof raw.data === "object" ? raw.data : null) as Record<string, unknown> | null;

  const fileName: string | undefined =
    (typeof data?.file_name === "string" && data.file_name ? data.file_name : undefined) ??
    (typeof data?.fileName === "string" && data.fileName ? data.fileName : undefined) ??
    (typeof data?.filename === "string" && data.filename ? data.filename : undefined) ??
    (typeof raw.file_name === "string" && raw.file_name ? raw.file_name : undefined) ??
    (typeof raw.filename === "string" && raw.filename ? raw.filename : undefined) ??
    (typeof raw.title === "string" && raw.title ? raw.title : undefined);

  return {
    success: true,
    service: typeof raw.service === "string" ? raw.service : "unknown",
    title: typeof raw.title === "string" ? raw.title : undefined,
    fileName,
    fileSize: typeof data?.file_size === "string" ? data.file_size
      : typeof data?.file_size === "number" && Number.isFinite(data.file_size) ? String(data.file_size)
      : typeof data?.fileSize === "string" ? data.fileSize
      : typeof data?.size === "string" ? data.size
      : typeof raw.file_size === "string" ? raw.file_size
      : typeof raw.file_size === "number" && Number.isFinite(raw.file_size) ? String(raw.file_size)
      : undefined,
    links: normaliseLinks(data, raw),
    executionTime: typeof raw.execution_time === "string" ? raw.execution_time : "",
  };
}

// ── MultiCloudLinks native scraper ───────────────────────────────────────────
// multicloudlinks.com/view/<id> hosts a simple page that lists download links
// (download.store, r2 buckets, etc.) in anchor tags.  Neither betafiles nor
// fzbypass supports it, so we scrape the final-redirect page directly.

const MULTICLOUD_HOST_LABELS = new Set(["multicloudlinks"]);

function isMultiCloudLinksUrl(rawUrl: string): boolean {
  try {
    const labels = new URL(rawUrl).hostname.toLowerCase().replace(/\.$/, "").split(".");
    return labels.length >= 2 && MULTICLOUD_HOST_LABELS.has(labels[labels.length - 2]);
  } catch { return false; }
}

async function bypassMultiCloudLinks(rawUrl: string, opts: BypassOptions = {}): Promise<BypassResponse> {
  const SCRAPE_TIMEOUT_MS = 25_000;
  let html: string;
  let finalUrl: string = rawUrl;
  try {
    const res = await fetch(rawUrl, {
      redirect: "follow",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,*/*",
      },
      signal: opts.signal ?? AbortSignal.timeout(SCRAPE_TIMEOUT_MS),
    });
    finalUrl = res.url || rawUrl;
    html = await res.text();
  } catch (err) {
    return {
      success: false,
      error: `MultiCloudLinks fetch failed: ${(err as Error).message}`,
      errorCode: "multicloudlinks_fetch_error",
    };
  }

  // Extract external anchor links from the page, excluding the host itself and
  // common CDN/font resources.
  const links: BypassLink[] = [];
  const seen = new Set<string>();
  // The page uses both single and double quotes for href attributes
  const hrefRe = /<a\b[^>]*\bhref=['"]([^'"]+)['"][^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = hrefRe.exec(html)) !== null) {
    const href = m[1].replace(/&amp;/gi, "&");
    if (!href.startsWith("http")) continue;
    try {
      const hrefHost = new URL(href).hostname.toLowerCase();
      if (
        hrefHost.includes("multicloudlinks") ||
        hrefHost.includes("font") ||
        hrefHost.includes("cdn.jsdelivr") ||
        hrefHost.includes("wp.com") ||
        hrefHost.includes("gravatar") ||
        hrefHost.includes("telegram") ||
        hrefHost === "t.me" || hrefHost.endsWith(".t.me") ||
        hrefHost.includes("whatsapp") ||
        hrefHost.includes("facebook") ||
        hrefHost.includes("twitter") ||
        hrefHost.includes("cloudflareinsights") ||
        hrefHost.includes("google")
      ) continue;
    } catch { continue; }
    if (seen.has(href)) continue;
    seen.add(href);
    const anchorText = m[2].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    const quality = anchorText.match(/\b(?:2160p|4k|1440p|1080p|720p|480p|360p)\b/i)?.[0];
    links.push({ url: href, name: anchorText || undefined, quality });
  }

  if (links.length === 0) {
    return {
      success: false,
      error: "MultiCloudLinks page contained no recognisable download links.",
      errorCode: "multicloudlinks_no_links",
    };
  }

  return {
    success: true,
    service: "multicloudlinks",
    title: html.match(/<title[^>]*>([^<]+)/i)?.[1]?.replace(/\s*[-|–].*$/, "").trim() || undefined,
    links,
    executionTime: "",
  };
}

const DUDUX_HOST_LABELS = new Set(["dudux"]);

function isDuduxUrl(rawUrl: string): boolean {
  try {
    const labels = new URL(rawUrl).hostname.toLowerCase().replace(/\.$/, "").split(".");
    return labels.length >= 2 && DUDUX_HOST_LABELS.has(labels[labels.length - 2]);
  } catch {
    return false;
  }
}

async function bypassDudux(rawUrl: string, opts: BypassOptions = {}): Promise<BypassResponse> {
  let pageUrl: URL;
  try {
    pageUrl = new URL(rawUrl);
  } catch {
    return { success: false, error: "Invalid Dudux URL.", errorCode: "dudux_error" };
  }

  const segment = pageUrl.pathname.split("/").filter(Boolean).at(-1);
  if (!segment) {
    return { success: false, error: "Dudux post ID is missing.", errorCode: "dudux_error" };
  }

  let post: Record<string, unknown>;
  try {
    const postResponse = await fetch(`${pageUrl.origin}/api/posts/${encodeURIComponent(segment)}`, {
      headers: { Accept: "application/json", "User-Agent": "Movi4uBot/1.0" },
      signal: opts.signal ?? AbortSignal.timeout(20_000),
    });
    if (!postResponse.ok) {
      return {
        success: false,
        error: `Dudux post lookup returned HTTP ${postResponse.status}.`,
        errorCode: "dudux_post_error",
      };
    }
    post = await postResponse.json() as Record<string, unknown>;
  } catch (error) {
    return {
      success: false,
      error: `Dudux post lookup failed: ${(error as Error).message}`,
      errorCode: "dudux_post_error",
    };
  }

  const title = typeof post.title === "string" ? post.title : undefined;
  const rawFiles = Array.isArray(post.files) ? post.files : [];
  const links: BypassLink[] = [];

  for (const rawFile of rawFiles) {
    if (!rawFile || typeof rawFile !== "object") continue;
    const file = rawFile as Record<string, unknown>;
    const fileId = typeof file.id === "string" ? file.id : "";
    const downloadName = typeof file.downloadName === "string" ? file.downloadName : undefined;
    if (!fileId) continue;

    const mirror = file.hasR2Mirror === true
      ? "r2"
      : file.hasPhotosMirror === true
        ? "photos"
        : "";
    if (!mirror) continue;

    try {
      const downloadResponse = await fetch(`${pageUrl.origin}/api/downloads`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Origin: pageUrl.origin,
          Referer: pageUrl.toString(),
          "User-Agent": "Mozilla/5.0 (compatible; Movi4uBot/1.0)",
        },
        body: JSON.stringify({ fileId, mirror }),
        signal: opts.signal ?? AbortSignal.timeout(20_000),
      });
      if (!downloadResponse.ok) continue;
      const download = await downloadResponse.json() as { url?: unknown; expiresAt?: unknown };
      if (typeof download.url !== "string") continue;
      links.push({
        url: download.url,
        name: downloadName,
        fileName: downloadName,
        size: typeof file.sizeBytes === "string" ? file.sizeBytes : undefined,
        quality: (downloadName?.match(/\b(?:2160p|1440p|1080p|720p|480p|360p|4k)\b/i)?.[0]),
      });
    } catch {
      continue;
    }
  }

  if (!links.length) {
    return {
      success: false,
      error: "Dudux did not return any playable download links.",
      errorCode: "dudux_no_links",
    };
  }

  return {
    success: true,
    service: "dudux",
    title,
    fileName: title,
    links,
    executionTime: "",
  };
}

// Hosts that betafiles doesn't support — route through FZBypassBot first.
const FZ_PRIMARY_HOST_LABELS = new Set([
  "drivehub", "extralink",
  "sharespark",
  "skymovieshd", "toonworld4all", "hdhub4u",
  "hdwebmovies", "4khdhub",
  "nexdrive",
  "movies4u", "dudux",
]);

function isFzPrimaryUrl(rawUrl: string): boolean {
  try {
    const labels = new URL(rawUrl).hostname.toLowerCase().replace(/\.$/, "").split(".");
    return labels.length >= 2 && FZ_PRIMARY_HOST_LABELS.has(labels[labels.length - 2]);
  } catch { return false; }
}

async function bypassUrlUncached(url: string, opts: BypassOptions = {}): Promise<BypassResponse> {
  // Dudux exposes a public post/file API and a signed download mint endpoint.
  if (isDuduxUrl(url)) {
    const native = await bypassDudux(url, opts);
    if (native.success) return native;
    console.warn(`[bypassClient] native Dudux resolver failed, falling through: ${native.error}`);
  }

  // ── MultiCloudLinks native scraper ─
  if (isMultiCloudLinksUrl(url)) {
    const native = await bypassMultiCloudLinks(url, opts);
    if (native.success) return native;
    console.warn(`[bypassClient] native multicloudlinks scraper failed, falling through: ${native.error}`);
  }

  // ── Inline scrapers (vegamoviez, hblinks, hubcloud, gdflix, filmyfly) ────────
  const inlineScraper = getInlineScraper(url);
  if (inlineScraper) {
    try {
      const result = await inlineScraper(url);
      if (result.success) return result;
      // Inline scraper failed — continue to the primary bypass API.
      console.warn(`[bypassClient] inline scraper failed, falling through: ${result.error}`);
    } catch (inlineErr) {
      console.warn(`[bypassClient] inline scraper threw, falling through: ${(inlineErr as Error).message}`);
    }
  }

  // ── FZBypassBot primary — DDL sites betafiles doesn't handle ────────────
  // These sites are routed through FZBypassBot first before trying betafiles.
  if (isFzPrimaryUrl(url) && fzBypassConfigured()) {
    try {
      const result = await bypassUrlViaFZBot(url, opts);
      if (result.success) return result;
      // FZBot failed — fall through to betafiles if available
    } catch { /* fall through */ }
  }

  const supportedBypassUrl = isSupportedBypassUrl(url);
  if (!isHttpUrl(url)) {
    return {
      success: false,
      error: "This URL is not a valid HTTP(S) destination.",
      errorCode: "unsupported_host",
    };
  }
  if (!supportedBypassUrl && !fzBypassConfigured()) {
    return {
      success: false,
      error: "This host is not supported by the configured bypass service.",
      errorCode: "unsupported_host",
    };
  }

  // ── Primary: betafiles API ────────────────────────────────────────────────
  const primaryAvailable = Boolean(BYPASS_API_KEY) && bypassCircuitOpenUntil <= Date.now();

  if (supportedBypassUrl && primaryAvailable) {
    try {
      const result = await _primaryBypass(url, opts);
      if (result.success) return result;
      // Primary answered but could not resolve — fall back to FZBypassBot if configured
      if (!fzBypassConfigured()) return result;
      console.warn(`[bypassClient] primary could not resolve, trying FZBypassBot: ${result.error}`);
    } catch (primaryErr) {
      // Primary threw (network error, non-JSON 502 etc.) — fall through to FZBot
      if (!fzBypassConfigured()) throw primaryErr;
      console.warn(`[bypassClient] primary failed, trying FZBypassBot: ${(primaryErr as Error).message}`);
    }
  } else if (supportedBypassUrl && !fzBypassConfigured()) {
    throw new Error("BYPASS_API_KEY is not configured.");
  }

  // ── Fallback: FZBypassBot API ─────────────────────────────────────────────
  return bypassUrlViaFZBot(url, opts);
}

const BYPASS_CACHE_MS = Number(process.env.BYPASS_CACHE_MS ?? 5 * 60 * 1000);
const BYPASS_FAILURE_CACHE_MS = Number(process.env.BYPASS_FAILURE_CACHE_MS ?? 30 * 1000);
const bypassResponseCache = new Map<string, { expiresAt: number; value: BypassResponse }>();
const bypassInFlight = new Map<string, Promise<BypassResponse>>();

export function bypassUrl(url: string, opts: BypassOptions = {}): Promise<BypassResponse> {
  if (opts.signal) return bypassUrlUncached(url, opts);

  const force = opts.force ?? false;
  const cacheKey = String(url);
  if (!force) {
    const cached = bypassResponseCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.value);
  }
  const inflightKey = `${force ? "force:" : "normal:"}${cacheKey}`;
  const pending = bypassInFlight.get(inflightKey);
  if (pending) return pending;
  const request = (async () => {
    if (!force) {
      const cached = await getCachedJson<BypassResponse>(cacheKeyFor("bypass", cacheKey));
      if (cached.found && cached.value) {
        bypassResponseCache.set(cacheKey, {
          expiresAt: Date.now() + (cached.value.success ? BYPASS_CACHE_MS : BYPASS_FAILURE_CACHE_MS),
          value: cached.value,
        });
        return cached.value;
      }
    }

    const result = await withBypassConcurrencyLimit(() => bypassUrlUncached(url, opts));
    if (!force) {
      const ttlMs = result.success ? BYPASS_CACHE_MS : BYPASS_FAILURE_CACHE_MS;
      bypassResponseCache.set(cacheKey, { expiresAt: Date.now() + ttlMs, value: result });
      await setCachedJson(cacheKeyFor("bypass", cacheKey), result, Math.ceil(ttlMs / 1000));
    }
    return result;
  })();
  bypassInFlight.set(inflightKey, request);
  void request.finally(() => bypassInFlight.delete(inflightKey)).catch(() => {});
  return request;
}
