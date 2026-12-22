const TMDB_BASE_URL = "https://api.themoviedb.org/3";
const TMDB_STOP_WORDS = new Set(["a", "an", "and", "of", "the", "to", "in"]);

function normalizeTitle(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/([\p{Script=Latin}])\p{M}+/gu, "$1")
    .toLowerCase()
    .replace(/([\p{L}\p{N}])['’]([\p{L}\p{N}])/gu, "$1$2")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function meaningfulTokens(value) {
  return normalizeTitle(value)
    .split(/\s+/)
    .filter((token) => token && !TMDB_STOP_WORDS.has(token));
}

export function scoreTmdbTitle(query, hit) {
  const normalizedQuery = normalizeTitle(query);
  if (!normalizedQuery) return 0;

  const candidates = [
    hit?.title,
    hit?.name,
    hit?.original_title,
    hit?.original_name,
  ].filter((value) => typeof value === "string" && value.trim());

  if (candidates.some((candidate) => normalizeTitle(candidate) === normalizedQuery)) {
    return 1;
  }

  const queryTokens = meaningfulTokens(query);
  if (!queryTokens.length) return 0;

  let bestScore = 0;
  for (const candidate of candidates) {
    const candidateTokens = meaningfulTokens(candidate);
    if (queryTokens.length === 1) {
      if (candidateTokens.length === 1 && candidateTokens[0] === queryTokens[0]) {
        bestScore = Math.max(bestScore, 0.95);
      }
      continue;
    }

    const matchedTokens = queryTokens.filter((token) => candidateTokens.includes(token));
    const coverage = matchedTokens.length / queryTokens.length;
    if (coverage === 1) {
      bestScore = Math.max(bestScore, 0.9);
    }
  }

  return bestScore;
}

function resultYear(hit, type) {
  const date = type === "tv" ? hit?.first_air_date : hit?.release_date;
  const year = Number(String(date || "").slice(0, 4));
  return Number.isSafeInteger(year) && year > 0 ? year : null;
}

export class TmdbLookupError extends Error {
  constructor(message) {
    super(message);
    this.name = "TmdbLookupError";
  }
}

export async function findTmdbApproval(
  query,
  { year, isSeries = false, apiKey, fetchImpl = fetch } = {},
) {
  if (!apiKey) throw new TmdbLookupError("TMDB_API_KEY is required to verify channel media.");
  if (!meaningfulTokens(query).length) return null;

  const types = isSeries ? ["tv", "movie"] : ["movie", "tv"];
  async function searchTypes(filterByYear, requireExactYear = false) {
    let bestMatch = null;
    let bestScore = 0;

    for (const type of types) {
      const url = new URL(`${TMDB_BASE_URL}/search/${type}`);
      url.searchParams.set("api_key", apiKey);
      url.searchParams.set("query", query);
      url.searchParams.set("language", "en-US");
      if (year && filterByYear) {
        url.searchParams.set(type === "tv" ? "first_air_date_year" : "year", String(year));
      }

      let response;
      try {
        response = await fetchImpl(url.toString(), { signal: AbortSignal.timeout(10_000) });
      } catch (error) {
        throw new TmdbLookupError(`TMDB lookup failed: ${error?.message || "network error"}`);
      }
      if (!response.ok) {
        throw new TmdbLookupError(`TMDB lookup failed (HTTP ${response.status}).`);
      }

      let data;
      try {
        data = await response.json();
      } catch {
        throw new TmdbLookupError("TMDB returned an invalid search response.");
      }

      for (const hit of (Array.isArray(data?.results) ? data.results : []).slice(0, 10)) {
        const score = scoreTmdbTitle(query, hit);
        const matchedYear = resultYear(hit, type);
        if (
          score < 0.85 ||
          (year && (requireExactYear ? matchedYear !== year : matchedYear && matchedYear !== year))
        ) continue;
        if (score > bestScore) {
          bestMatch = { hit, type };
          bestScore = score;
        }
      }
    }

    return bestMatch;
  }

  const yearFilteredMatch = await searchTypes(true);
  if (yearFilteredMatch || !year) return yearFilteredMatch;
  return searchTypes(false, true);
}
