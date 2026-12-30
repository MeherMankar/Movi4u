import {
  isImdbKitEnabled,
  searchImdbKitCandidates,
} from "@workspace/imdb-kit-client";

const TMDB_BASE_URL = "https://api.themoviedb.org/3";
const TMDB_STOP_WORDS = new Set(["a", "an", "and", "of", "the", "to", "in"]);
const TMDB_FUZZY_MIN_SCORE = 0.8;
const TMDB_FUZZY_MIN_MARGIN = 0.04;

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

function strictTitleScore(query, hit) {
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

    if (queryTokens.every((token) => candidateTokens.includes(token))) {
      bestScore = Math.max(bestScore, 0.9);
    }
  }

  return bestScore;
}

function editDistance(left, right) {
  const leftChars = [...left];
  const rightChars = [...right];
  let previous = Array.from({ length: rightChars.length + 1 }, (_, index) => index);

  for (let row = 1; row <= leftChars.length; row++) {
    const current = [row];
    for (let column = 1; column <= rightChars.length; column++) {
      current[column] = Math.min(
        current[column - 1] + 1,
        previous[column] + 1,
        previous[column - 1] + Number(leftChars[row - 1] !== rightChars[column - 1]),
      );
    }
    previous = current;
  }
  return previous[rightChars.length];
}

function normalizedSimilarity(left, right) {
  const maxLength = Math.max([...left].length, [...right].length);
  return maxLength ? 1 - editDistance(left, right) / maxLength : 1;
}

function fuzzyTitleScore(query, hit) {
  const normalizedQuery = normalizeTitle(query);
  if (normalizedQuery.length < 6 || !meaningfulTokens(query).length) return 0;

  const candidates = [
    hit?.title,
    hit?.name,
    hit?.original_title,
    hit?.original_name,
  ].filter((value) => typeof value === "string" && value.trim());
  let bestScore = 0;

  for (const candidate of candidates) {
    const normalizedCandidate = normalizeTitle(candidate);
    if (normalizedCandidate.length < 6) continue;

    bestScore = Math.max(
      bestScore,
      normalizedSimilarity(normalizedQuery, normalizedCandidate),
      normalizedSimilarity(
        normalizedQuery.split(/\s+/).sort().join(" "),
        normalizedCandidate.split(/\s+/).sort().join(" "),
      ),
    );
  }
  return bestScore > TMDB_FUZZY_MIN_SCORE ? bestScore : 0;
}

export function scoreTmdbTitle(query, hit) {
  return strictTitleScore(query, hit) || fuzzyTitleScore(query, hit);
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
  {
    year,
    isSeries = false,
    apiKey,
    fetchImpl = fetch,
    imdbKitEnabled = isImdbKitEnabled(),
    imdbSearchFn = searchImdbKitCandidates,
  } = {},
) {
  if (!apiKey) throw new TmdbLookupError("TMDB_API_KEY is required to verify channel media.");
  if (!meaningfulTokens(query).length) return null;

  const types = isSeries ? ["tv", "movie"] : ["movie", "tv"];
  async function searchTypes(
    searchQuery,
    searchYear,
    filterByYear,
    requireExactYear = false,
    selectedType,
  ) {
    let bestMatch = null;
    let bestScore = 0;

    for (const type of selectedType ? [selectedType] : types) {
      const url = new URL(`${TMDB_BASE_URL}/search/${type}`);
      url.searchParams.set("api_key", apiKey);
      url.searchParams.set("query", searchQuery);
      url.searchParams.set("language", "en-US");
      if (searchYear && filterByYear) {
        url.searchParams.set(type === "tv" ? "first_air_date_year" : "year", String(searchYear));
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

      const candidates = (Array.isArray(data?.results) ? data.results : []).slice(0, 20);
      const strictMatches = candidates
        .filter((hit) => {
          const matchedYear = resultYear(hit, type);
          return strictTitleScore(searchQuery, hit) >= 0.85 &&
            (!searchYear ||
              (requireExactYear ? matchedYear === searchYear : !matchedYear || matchedYear === searchYear));
        })
        .sort((left, right) =>
          strictTitleScore(searchQuery, right) - strictTitleScore(searchQuery, left),
        );

      let selected = strictMatches[0] ? {
        hit: strictMatches[0],
        score: strictTitleScore(searchQuery, strictMatches[0]),
      } : null;
      if (!selected && searchYear && filterByYear) {
        const normalizedQuery = normalizeTitle(searchQuery);
        const prefixMatches = normalizedQuery.length >= 6
          ? candidates.filter((hit) => {
            const matchedYear = resultYear(hit, type);
            return matchedYear === searchYear &&
              [
                hit?.title,
                hit?.name,
                hit?.original_title,
                hit?.original_name,
              ].some((candidate) =>
                typeof candidate === "string" &&
                normalizeTitle(candidate).startsWith(`${normalizedQuery} `),
              );
          })
          : [];
        if (prefixMatches.length === 1) {
          selected = { hit: prefixMatches[0], score: 0.88 };
        }
      }
      if (!selected) {
        const fuzzyMatches = candidates
          .filter((hit) => {
            const matchedYear = resultYear(hit, type);
            return !searchYear ||
              (requireExactYear ? matchedYear === searchYear : !matchedYear || matchedYear === searchYear);
          })
          .map((hit) => ({ hit, score: fuzzyTitleScore(searchQuery, hit) }))
          .filter(({ score }) => score > TMDB_FUZZY_MIN_SCORE)
          .sort((left, right) => right.score - left.score);
        if (
          fuzzyMatches[0] &&
          (!fuzzyMatches[1] || fuzzyMatches[0].score - fuzzyMatches[1].score >= TMDB_FUZZY_MIN_MARGIN)
        ) {
          selected = fuzzyMatches[0];
        }
      }

      if (selected && selected.score > bestScore) {
        bestMatch = { hit: selected.hit, type };
        bestScore = selected.score;
      }
    }

    return bestMatch;
  }

  const yearFilteredMatch = await searchTypes(query, year, Boolean(year));
  if (yearFilteredMatch) return yearFilteredMatch;
  if (year) {
    const unfilteredMatch = await searchTypes(query, year, false, true);
    if (unfilteredMatch) return unfilteredMatch;
  }
  if (!imdbKitEnabled) return null;

  let suggestions;
  try {
    suggestions = await imdbSearchFn(query, { isSeries, enabled: true });
  } catch (error) {
    console.warn(`[TMDB] IMDbKit title fallback failed: ${error?.message || error}`);
    return null;
  }

  const seen = new Set();
  const ranked = suggestions
    .filter((suggestion) =>
      typeof suggestion?.title === "string" &&
      suggestion.title.trim() &&
      suggestion.score > 80 &&
      (!year || !suggestion.year || suggestion.year === year),
    )
    .filter((suggestion) => {
      const key = [
        normalizeTitle(suggestion.title),
        suggestion.year ?? "",
        suggestion.type ?? "",
      ].join(":");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((left, right) => right.score - left.score)
    .slice(0, 5);
  if (!ranked.length) return null;
  if (ranked[1] && ranked[0].score - ranked[1].score < 4) return null;

  for (const suggestion of ranked) {
    const suggestionYear = Number(suggestion.year) || undefined;
    const searchYear = year ?? suggestionYear;
    const match = await searchTypes(
      suggestion.title,
      searchYear,
      Boolean(searchYear),
      false,
      suggestion.type || undefined,
    );
    if (match) return match;
    if (searchYear) {
      const exactYearMatch = await searchTypes(
        suggestion.title,
        searchYear,
        false,
        true,
        suggestion.type || undefined,
      );
      if (exactYearMatch) return exactYearMatch;
    }
  }
  return null;
}
