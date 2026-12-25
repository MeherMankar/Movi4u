import { cacheKeyFor, getCachedJson, setCachedJson, withBypassConcurrencyLimit } from "./redisCache";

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
  "katdrive",
  "katlinks",
  "kayoanime",
  "linkshub",
  "multiup",
  "multiup2",
  "nexdrive",
  "oladrive",
  "pressbee",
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
  // ── Shorteners ────────────────────────────────────────────────────────────
  "aylink",
  "boost",
  "buzzheavier",
  "cpmlink",
  "earnlinks",
  "gplinks",
  "gyanilinks",
  "liteurl",
  "mvurl",
  "ouo",
  "rslinks",
  "shareus",
  "shortxlinks",
  "shrinkme",
  "srnky",
  "clksz",
  "oii",
  "vplink",
  "cyberloom",
  "hubcdn",
  "tinyurl",
  "rekonise",
  "rkns",
  "sub2unlock",
  "sub2get",
  "mboost",
  "sub1s",
  "subtolink",
  "lootlinks",
  "lootlink",
  "lootdest",
  "adfoc",
  "adfly",
  // ── AdLinkFly network ─────────────────────────────────────────────────────
  "shortner",
  "urlshortx",
  "earnlink",
  "adrinolinks",
  "ronylink",
  "xpshort",
  "onepagelink",
  "moneykamalo",
  "tinyfy",
  "krownlinks",
  "du-link",
  "indianshortner",
  "short2url",
  "urlsopen",
  "linkpays",
  "sklinks",
  "link1s",
  "viplinks",
  "rocklinks",
  "v2links",
  "ez4short",
  "dalink",
  "bindaaslinks",
  "publicearn",
  "linkshortx",
  "shortingly",
  "tnshort",
  "tnvalue",
  "lolshort",
  "linkbnao",
  "easysky",
  "indiurl",
  "mdiskshortners",
  "mdisklink",
  "earnl",
  "vnshortener",
  "shortjambo",
  "flashlink",
  "pdisk",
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
      signal: opts.signal ?? AbortSignal.timeout(FZ_TIMEOUT_MS),
    });
  } catch (error) {
    throw new Error(`FZBypassBot unreachable: ${(error as Error).message}`);
  }

  const responseText = await response.text();
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(responseText) as Record<string, unknown>;
  } catch {
    throw new Error(`FZBypassBot returned non-JSON (HTTP ${response.status})`);
  }

  if (!response.ok || raw.ok === false) {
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
  const urlSet = new Set<string>();

  // Strategy 1: bare URLs on lines
  for (const line of resultRaw.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("http")) urlSet.add(trimmed);
  }

  // Strategy 2: href="..." in HTML output
  const hrefPattern = /href="(https?:\/\/[^"]+)"/g;
  let hm: RegExpExecArray | null;
  while ((hm = hrefPattern.exec(resultRaw)) !== null) {
    urlSet.add(hm[1]);
  }

  // Strategy 3: single URL as entire result
  if (urlSet.size === 0 && resultRaw.startsWith("http")) {
    urlSet.add(resultRaw.trim());
  }

  const links: BypassLink[] = [...urlSet].map(u => ({ url: u }));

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

  if (!response.ok || raw.success === false) {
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

// Hosts that betafiles doesn't support but VexoraBypassBot does natively.
// These bypass VexoraBypassBot's `/bypass` endpoint directly, skipping betafiles.
const FZ_PRIMARY_HOST_LABELS = new Set([
  "drivehub", "extraflix", "hubdrive", "extralink",
  "linkshub", "katlinks", "hblinks", "sharespark",
  "skymovieshd", "toonworld4all", "vegamoviez", "hdhub4u",
  "hdwebmovies", "bollyflix", "filmyfly", "4khdhub",
  "nexdrive", "gdflix", "hubcloud", "uploadhub",
]);

function isFzPrimaryUrl(rawUrl: string): boolean {
  try {
    const labels = new URL(rawUrl).hostname.toLowerCase().replace(/\.$/, "").split(".");
    return labels.length >= 2 && FZ_PRIMARY_HOST_LABELS.has(labels[labels.length - 2]);
  } catch { return false; }
}

async function bypassUrlUncached(url: string, opts: BypassOptions = {}): Promise<BypassResponse> {
  // ── VexoraBypassBot primary for DDL sites betafiles doesn't handle ────────
  if (isFzPrimaryUrl(url) && fzBypassConfigured()) {
    try {
      const result = await bypassUrlViaFZBot(url, opts);
      if (result.success) return result;
      // FZBot failed — fall through to betafiles if available
    } catch { /* fall through */ }
  }

  if (!isSupportedBypassUrl(url)) {
    return {
      success: false,
      error: "This host is not supported by the configured bypass service.",
      errorCode: "unsupported_host",
    };
  }

  // ── Primary: betafiles API ────────────────────────────────────────────────
  const primaryAvailable = Boolean(BYPASS_API_KEY) && bypassCircuitOpenUntil <= Date.now();

  if (primaryAvailable) {
    try {
      const result = await _primaryBypass(url, opts);
      return result;
    } catch (primaryErr) {
      // Primary threw (network error, non-JSON 502 etc.) — fall through to FZBot
      if (!fzBypassConfigured()) throw primaryErr;
      console.warn(`[bypassClient] primary failed, trying FZBypassBot: ${(primaryErr as Error).message}`);
    }
  } else if (!fzBypassConfigured()) {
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
