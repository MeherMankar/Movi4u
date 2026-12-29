import type { BypassLink, BypassResponse } from "./bypassClient";

/**
 * Client for FZBypassBot's local HTTP API.
 *
 * Endpoints used:
 *   POST /search            — find movie page URLs on index sites by title
 *   POST /search-and-bypass — search + resolve DDL links in one call
 *
 * Auth: X-API-Key: fz_<key>  (created via /apikey command in FZBypassBot)
 *
 * Base URL is configured via FZBYPASS_API_URL env var.
 * API key is configured via FZBYPASS_API_KEY env var.
 */

const BASE_URL = (process.env.FZBYPASS_API_URL ?? "").replace(/\/$/, "");
const API_KEY = process.env.FZBYPASS_API_KEY ?? "";
// Default 160s — /search-and-bypass with max_hits=10 scrapes + resolves up to 10 pages concurrently
const TIMEOUT_MS = Number(process.env.FZBYPASS_TIMEOUT_MS ?? 160_000);
const SEARCH_TIMEOUT_MS = Math.min(
  Math.max(Number(process.env.FZBYPASS_SEARCH_TIMEOUT_MS ?? 30_000), 5_000),
  TIMEOUT_MS,
);

export interface FzSearchHit {
  url: string;
  title: string;
  clean_title: string;
  site: string;
  year: string;
}

export interface FzBypassedResult {
  site: string;
  page_url: string;
  title: string;
  clean_title: string;
  year: string;
  ok: boolean;
  links: string[];
  link_labels?: Array<{ url: string; label: string }>;
  error?: string;
  raw?: string;
}

/** Minimum score (0–1) for a dudux title to be accepted as a match for the requested title. */
const DUDUX_TITLE_SCORE_MIN = 0.5;

/** Normalize a release title for comparison — strip quality/codec/source tags. */
function normalizeDuduxTitle(raw: string): string {
  return raw
    .replace(/\.(mkv|mp4|avi|mov|wmv|flv|webm|ts)$/i, "")
    .replace(/\b(?:2160p|1080p|720p|480p|4k|hdr|bluray|webrip|web[-.]dl|dvdrip|hdcam|amzn|nf|netflix|amazon|hulu|disney|zee5|sony|apple|hbo|multi|dual|hindi|english|dubbed|sub|season|complete|pack|s\d{1,2}e\d{1,2}|h\.?265|h\.?264|hevc|avc|dts|ddp?\d?|aac|ac3|eac3|dudu)\b.*/i, "")
    .replace(/[._-]+/g, " ")
    .trim()
    .toLowerCase();
}

function duduxTitleScore(query: string, candidate: string): number {
  const q = normalizeDuduxTitle(query);
  const c = normalizeDuduxTitle(candidate);
  if (!q || !c) return 0;
  if (c === q) return 1;
  if (c.startsWith(q) || q.startsWith(c)) return 0.9;
  // Jaccard similarity on words
  const qWords = new Set(q.split(/\s+/).filter(Boolean));
  const cWords = new Set(c.split(/\s+/).filter(Boolean));
  const intersection = [...qWords].filter((w) => cWords.has(w)).length;
  const union = new Set([...qWords, ...cWords]).size;
  return union > 0 ? intersection / union : 0;
}

/**
 * Search ddl.dudux.lol for a title and return matching page URLs as FzBypassedResult stubs.
 * The returned items have `ok: false` and no `links` — they provide page_url values for the
 * fzbypass bot (or the native multicloudlinks scraper) to resolve into direct download links.
 * This supplements the fzbypass site search with an additional well-structured DDL source.
 */
export async function searchDudux(
  title: string,
  year?: string | number,
  signal?: AbortSignal,
): Promise<FzBypassedResult[]> {
  const DUDUX_BASE = "https://ddl.dudux.lol";
  const params = new URLSearchParams({ q: title, limit: "20" });
  if (year) params.set("year", String(year));

  let searchData: { items?: Array<{ publicId: number; slug: string; title: string; tmdbType?: string; releaseDate?: string }> };
  try {
    const res = await fetch(`${DUDUX_BASE}/api/posts?${params}`, {
      headers: { "Accept": "application/json", "User-Agent": "Mozilla/5.0 (compatible; Movi4uBot/1.0)" },
      signal: signal ?? AbortSignal.timeout(15_000),
    });
    if (!res.ok) return [];
    searchData = await res.json() as typeof searchData;
  } catch {
    return [];
  }

  const results: FzBypassedResult[] = [];
  for (const item of searchData.items ?? []) {
    const score = duduxTitleScore(title, item.title);
    if (score < DUDUX_TITLE_SCORE_MIN) continue;

    const itemYear = item.releaseDate ? item.releaseDate.slice(0, 4) : "";
    if (year && itemYear && Math.abs(Number(itemYear) - Number(year)) > 1) continue;

    const pageUrl = `${DUDUX_BASE}/${item.slug}`;
    results.push({
      site: "dudux",
      page_url: pageUrl,
      title: item.title,
      clean_title: normalizeDuduxTitle(item.title),
      year: itemYear,
      ok: false,          // No links resolved yet — fzbypass will handle the page
      links: [],
      error: "dudux:needs-bypass",
    });
  }

  return results;
}

function headers() {
  return {
    "Content-Type": "application/json",
    "X-API-Key": API_KEY,
  };
}

function assertConfigured() {
  if (!BASE_URL) throw new Error("FZBYPASS_API_URL is not configured.");
  if (!API_KEY) throw new Error("FZBYPASS_API_KEY is not configured.");
}

function extractBypassLinks(value: unknown): BypassLink[] {
  const text = typeof value === "string" ? value.replace(/&amp;/gi, "&") : "";
  // When fzbypass cannot resolve a final CDN URL it returns ok:true but the
  // result HTML still contains the original provider URL inside an <a href>.
  // Extracting that URL causes an infinite bypass loop — treat it as empty.
  if (text.includes("No direct download links could be resolved")) return [];
  const urls = text.match(/https?:\/\/[^\s"'<>]+/gi) ?? [];
  return [...new Set(urls.map((url) => url.replace(/[),.;\]}]+$/g, "")))]
    .map((url) => ({ url }));
}

export async function fzBypassUrl(url: string, signal?: AbortSignal): Promise<BypassResponse> {
  assertConfigured();
  const res = await fetch(`${BASE_URL}/bypass`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ url }),
    signal: signal ?? AbortSignal.timeout(TIMEOUT_MS),
  });
  const responseText = await res.text();
  let data: { ok?: boolean; result?: unknown; error?: string };
  try {
    data = JSON.parse(responseText) as typeof data;
  } catch {
    const detail = responseText.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 240);
    throw new Error(
      `FZBypass API returned non-JSON response (HTTP ${res.status})${detail ? `: ${detail}` : ""}.`,
    );
  }

  if (!res.ok || data.ok !== true) {
    return {
      success: false,
      error: data.error || `FZBypass API returned HTTP ${res.status}.`,
      errorCode: `fzbypass_http_${res.status}`,
      service: "fzbypass",
    };
  }

  const links = extractBypassLinks(data.result);
  if (links.length === 0 && typeof data.result === "string" && data.result.trim()) {
    // extractBypassLinks returned nothing — could be "No direct download links" or
    // an unexpected format.  Surface a failure rather than a silent empty-links success.
    return {
      success: false,
      error: "FZBypassBot could not resolve a direct download link from this provider.",
      errorCode: "fzbypass_no_direct_link",
      service: "fzbypass",
    };
  }

  return {
    success: true,
    service: "fzbypass",
    links,
    executionTime: "",
  };
}

/**
 * Search index sites for a movie/series by title.
 * Returns candidate page URLs — does not resolve DDL links.
 */
export async function fzSearch(
  title: string,
  year?: string | number,
  maxHits = 5,
  timeoutMs = SEARCH_TIMEOUT_MS,
): Promise<FzSearchHit[]> {
  assertConfigured();
  const res = await fetch(`${BASE_URL}/search`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ title, year: year ? String(year) : "", max_hits: maxHits }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await res.json() as { ok: boolean; hits?: FzSearchHit[]; error?: string };
  if (!data.ok) throw new Error(data.error ?? `FZBypass search failed (HTTP ${res.status})`);
  return data.hits ?? [];
}

export function buildFzSearchVariants(title: string): string[] {
  const normalized = title
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return [];

  const variants = [normalized];
  const compact = normalized.replace(/\s+/g, "");
  if (/^[a-z]{7,30}$/.test(compact)) {
    const splits = Array.from({ length: compact.length - 1 }, (_, index) => index + 1)
      .sort((left, right) =>
        Math.abs(left - compact.length / 2) - Math.abs(right - compact.length / 2) ||
        left - right,
      )
      .slice(0, 5)
      .map((index) => `${compact.slice(0, index)} ${compact.slice(index)}`);
    variants.push(...splits);
  }

  return [...new Set(variants)].slice(0, 6);
}

async function fzSearchVariants(
  title: string,
  year?: string | number,
): Promise<FzSearchHit[]> {
  const variants = buildFzSearchVariants(title);
  const settled = await Promise.allSettled(
    variants.map((variant) => fzSearch(variant, year, 5, SEARCH_TIMEOUT_MS)),
  );
  const hits: FzSearchHit[] = [];
  const seen = new Set<string>();
  for (const result of settled) {
    if (result.status !== "fulfilled") continue;
    for (const hit of result.value) {
      const key = `${hit.url}|${hit.clean_title}|${hit.year}`;
      if (seen.has(key)) continue;
      seen.add(key);
      hits.push(hit);
    }
  }
  return hits;
}

/**
 * fzSearchAndBypass — try /bypass-title first (direct slug construction),
 * fall back to /search-and-bypass (site search + bypass) if no results.
 * Also queries ddl.dudux.lol as an additional source and merges in page URLs
 * for the caller to bypass.
 */
export async function fzSearchAndBypass(
  title: string,
  year?: string | number,
): Promise<FzBypassedResult[]> {
  assertConfigured();

  // 1. Try direct title→slug bypass (faster)
  let fzResults: FzBypassedResult[] = [];
  try {
    const res = await fetch(`${BASE_URL}/bypass-title`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ title, year: year ? String(year) : "" }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.ok) {
      const data = await res.json() as { ok: boolean; results?: FzBypassedResult[]; error?: string };
      if (data.ok && data.results && data.results.length > 0) {
        fzResults = data.results;
      }
    }
  } catch { /* fall through to search */ }

  if (fzResults.length === 0) {
    // 2. Fall back to full site search + bypass — request all sites (max_hits=20)
    const res = await fetch(`${BASE_URL}/search-and-bypass`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ title, year: year ? String(year) : "", max_hits: 20 }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status !== 404) {
      const data = await res.json() as { ok: boolean; results?: FzBypassedResult[]; error?: string };
      if (!data.ok && res.status !== 200) throw new Error(data.error ?? `FZBypass search-and-bypass failed`);
      fzResults = data.results ?? [];
    }
  }

  // 3. If the bypass search found no usable candidates, use /search variants.
  //    This catches concatenated titles such as "herapheri" → "hera pheri".
  const weakResults = fzResults.length === 0 ||
    fzResults.every((result) => !result.ok || result.links.length === 0);
  if (weakResults) {
    const searchHits = await fzSearchVariants(title, year);
    const existingPageUrls = new Set(fzResults.map((result) => result.page_url));
    for (const hit of searchHits) {
      if (!hit.url || existingPageUrls.has(hit.url)) continue;
      existingPageUrls.add(hit.url);
      fzResults.push({
        site: hit.site || "fzsearch",
        page_url: hit.url,
        title: hit.title || title,
        clean_title: hit.clean_title || title,
        year: hit.year || (year ? String(year) : ""),
        ok: false,
        links: [],
        error: "fzsearch:needs-bypass",
      });
    }
  }

  // 4. Merge dudux results — run in parallel with the fzbypass search above
  //    (the dudux search runs alongside; we add its page URLs as additional candidates)
  const duduxResults = await searchDudux(title, year);
  if (duduxResults.length > 0) {
    const existingPageUrls = new Set(fzResults.map((r) => r.page_url));
    for (const dr of duduxResults) {
      if (!existingPageUrls.has(dr.page_url)) {
        fzResults.push(dr);
      }
    }
  }

  return fzResults;
}

export function fzConfigured(): boolean {
  return Boolean(BASE_URL && API_KEY);
}
