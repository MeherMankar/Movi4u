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
): Promise<FzSearchHit[]> {
  assertConfigured();
  const res = await fetch(`${BASE_URL}/search`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ title, year: year ? String(year) : "", max_hits: maxHits }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const data = await res.json() as { ok: boolean; hits?: FzSearchHit[]; error?: string };
  if (!data.ok) throw new Error(data.error ?? `FZBypass search failed (HTTP ${res.status})`);
  return data.hits ?? [];
}

/**
 * fzSearchAndBypass — try /bypass-title first (direct slug construction),
 * fall back to /search-and-bypass (site search + bypass) if no results.
 */
export async function fzSearchAndBypass(
  title: string,
  year?: string | number,
): Promise<FzBypassedResult[]> {
  assertConfigured();

  // 1. Try direct title→slug bypass (faster)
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
        return data.results;
      }
    }
  } catch { /* fall through to search */ }

  // 2. Fall back to full site search + bypass — request all sites (max_hits=20)
  const res = await fetch(`${BASE_URL}/search-and-bypass`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ title, year: year ? String(year) : "", max_hits: 20 }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.status === 404) return [];
  const data = await res.json() as { ok: boolean; results?: FzBypassedResult[]; error?: string };
  if (!data.ok && res.status !== 200) throw new Error(data.error ?? `FZBypass search-and-bypass failed`);
  return data.results ?? [];
}

export function fzConfigured(): boolean {
  return Boolean(BASE_URL && API_KEY);
}
