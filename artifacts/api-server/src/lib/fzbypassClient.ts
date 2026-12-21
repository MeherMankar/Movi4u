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
const TIMEOUT_MS = Number(process.env.FZBYPASS_TIMEOUT_MS ?? 45_000);

export interface FzSearchHit {
  url: string;
  title: string;
  site: string;
  year: string;
}

export interface FzBypassedResult {
  site: string;
  page_url: string;
  title: string;
  year: string;
  ok: boolean;
  links: string[];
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
 * Search index sites AND resolve DDL/stream links in one call.
 * This is the primary function used by on-demand fetch.
 */
export async function fzSearchAndBypass(
  title: string,
  year?: string | number,
): Promise<FzBypassedResult[]> {
  assertConfigured();
  const res = await fetch(`${BASE_URL}/search-and-bypass`, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ title, year: year ? String(year) : "" }),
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
