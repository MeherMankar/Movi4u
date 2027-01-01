export interface TmdbTitleCandidate {
  id: number;
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  release_date?: string;
  first_air_date?: string;
}

export interface TmdbSearchQuery {
  query: string;
  year?: number;
  preferredType: "movie" | "tv";
}

export interface ImdbTitleSuggestion {
  title: string;
  year: number | null;
  type: "movie" | "tv" | null;
  score: number;
}

const STOP_WORDS = new Set(["a", "an", "and", "of", "the", "to", "in"]);
const FUZZY_MIN_SCORE = 0.8;
const FUZZY_MIN_MARGIN = 0.04;

function normalizeTitle(value: string): string {
  return value
    .normalize("NFD")
    .replace(/([\p{Script=Latin}])\p{M}+/gu, "$1")
    .toLowerCase()
    .replace(/([\p{L}\p{N}])['’]([\p{L}\p{N}])/gu, "$1$2")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function strictTitleScore(query: string, hit: TmdbTitleCandidate): number {
  const normalizedQuery = normalizeTitle(query);
  const titles = [hit.title, hit.name, hit.original_title, hit.original_name]
    .filter((value): value is string => Boolean(value?.trim()));

  if (titles.some((title) => normalizeTitle(title) === normalizedQuery)) return 1;

  const queryTokens = normalizedQuery.split(/\s+/).filter((token) => token && !STOP_WORDS.has(token));
  if (queryTokens.length < 2) return 0;

  return titles.some((title) => {
    const candidateTokens = normalizeTitle(title)
      .split(/\s+/)
      .filter((token) => token && !STOP_WORDS.has(token));
    return queryTokens.every((token) => candidateTokens.includes(token));
  }) ? 0.9 : 0;
}

function editDistance(left: string, right: string): number {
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

function normalizedSimilarity(left: string, right: string): number {
  const maxLength = Math.max([...left].length, [...right].length);
  return maxLength ? 1 - editDistance(left, right) / maxLength : 1;
}

function fuzzyTitleScore(query: string, hit: TmdbTitleCandidate): number {
  const normalizedQuery = normalizeTitle(query);
  if (normalizedQuery.length < 6) return 0;

  const titles = [hit.title, hit.name, hit.original_title, hit.original_name]
    .filter((value): value is string => Boolean(value?.trim()));
  let bestScore = 0;

  for (const title of titles) {
    const normalizedCandidate = normalizeTitle(title);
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
  return bestScore > FUZZY_MIN_SCORE ? bestScore : 0;
}

export function scoreTmdbTitle(query: string, hit: TmdbTitleCandidate): number {
  return strictTitleScore(query, hit) || fuzzyTitleScore(query, hit);
}

function fuzzyTokenTitleScore(query: string, hit: TmdbTitleCandidate): number {
  const queryTokens = normalizeTitle(query)
    .split(/\s+/)
    .filter((token) => token.length >= 4 && !STOP_WORDS.has(token));
  if (!queryTokens.length) return 0;

  const titles = [hit.title, hit.name, hit.original_title, hit.original_name]
    .filter((value): value is string => Boolean(value?.trim()));
  let bestScore = 0;

  for (const title of titles) {
    const candidateTokens = normalizeTitle(title).split(/\s+/).filter(Boolean);
    const scores = queryTokens.map((queryToken) => {
      let bestTokenScore = 0;
      for (const candidateToken of candidateTokens) {
        const maxLength = Math.max([...queryToken].length, [...candidateToken].length);
        const distance = editDistance(queryToken, candidateToken);
        if (distance <= Math.floor(maxLength * 0.35)) {
          bestTokenScore = Math.max(bestTokenScore, 1 - distance / maxLength);
        }
      }
      return bestTokenScore;
    });

    if (scores.every((score) => score >= 0.65)) {
      bestScore = Math.max(bestScore, scores.reduce((sum, score) => sum + score, 0) / scores.length);
    }
  }
  return bestScore;
}

export function rankTmdbTokenMatches<T extends TmdbTitleCandidate>(
  candidates: T[],
  query: string,
): T[] {
  return candidates
    .map((candidate) => ({ candidate, score: fuzzyTokenTitleScore(query, candidate) }))
    .filter(({ score }) => score >= 0.65)
    .sort((left, right) => right.score - left.score)
    .slice(0, 20)
    .map(({ candidate }) => candidate);
}

export function tmdbSearchTerms(query: string): string[] {
  return [...new Set(
    normalizeTitle(query)
      .split(/\s+/)
      .filter((token) => token.length >= 4 && !STOP_WORDS.has(token)),
  )]
    .sort((left, right) => right.length - left.length)
    .slice(0, 3);
}

export function matchesTmdbYear(
  hit: TmdbTitleCandidate,
  type: "movie" | "tv",
  year?: number,
): boolean {
  if (!year) return true;
  const rawDate = type === "tv" ? hit.first_air_date : hit.release_date;
  const hitYear = Number(String(rawDate ?? "").slice(0, 4));
  return !Number.isSafeInteger(hitYear) || hitYear <= 0 || hitYear === year;
}

export function selectTmdbMatch<T extends TmdbTitleCandidate>(
  candidates: T[],
  query: string,
  type: "movie" | "tv",
  year?: number,
): T | null {
  const eligible = candidates
    .slice(0, 20)
    .filter((candidate) =>
      strictTitleScore(query, candidate) >= 0.85 &&
      matchesTmdbYear(candidate, type, year),
    )
    .sort((left, right) => strictTitleScore(query, right) - strictTitleScore(query, left));
  if (eligible.length) return eligible[0];

  const fuzzy = candidates
    .slice(0, 20)
    .filter((candidate) => matchesTmdbYear(candidate, type, year))
    .map((candidate) => ({ candidate, score: fuzzyTitleScore(query, candidate) }))
    .filter(({ score }) => score > FUZZY_MIN_SCORE)
    .sort((left, right) => right.score - left.score);
  if (!fuzzy.length) return null;
  if (fuzzy[1] && fuzzy[0].score - fuzzy[1].score < FUZZY_MIN_MARGIN) return null;
  return fuzzy[0].candidate;
}

export async function findBestTmdbMatch<T extends TmdbTitleCandidate>(
  queries: TmdbSearchQuery[],
  search: (query: string, type: "movie" | "tv", year?: number) => Promise<T[]>,
  searchImdb?: (query: string, isSeries: boolean) => Promise<ImdbTitleSuggestion[]>,
): Promise<{ hit: T; type: "movie" | "tv" } | null> {
  async function searchQueries(searchQueries: TmdbSearchQuery[]) {
    let best: { hit: T; type: "movie" | "tv" } | null = null;
    let bestScore = 0;

    for (const candidate of searchQueries) {
      const types: Array<"movie" | "tv"> = candidate.preferredType === "tv"
        ? ["tv", "movie"]
        : ["movie", "tv"];
      for (const type of types) {
        const hit = selectTmdbMatch(
          await search(candidate.query, type, candidate.year),
          candidate.query,
          type,
          candidate.year,
        );
        if (!hit) continue;

        const score = scoreTmdbTitle(candidate.query, hit);
        if (score === 1) return { hit, type };
        if (score > bestScore) {
          best = { hit, type };
          bestScore = score;
        }
      }
    }
    return best;
  }

  const directMatch = await searchQueries(queries);
  if (directMatch || !searchImdb) return directMatch;

  for (const query of queries) {
    const suggestions = await searchImdb(query.query, query.preferredType === "tv");
    const seen = new Set<string>();
    const ranked = suggestions
      .filter((suggestion) =>
        suggestion.title.trim() &&
        suggestion.score > 80 &&
        (!query.year || !suggestion.year || suggestion.year === query.year),
      )
      .filter((suggestion) => {
        const key = `${normalizeTitle(suggestion.title)}:${suggestion.year ?? ""}:${suggestion.type ?? ""}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((left, right) => right.score - left.score);
    if (!ranked.length) continue;
    if (ranked[1] && ranked[0].score - ranked[1].score < 4) continue;

    const correctedQueries = ranked.slice(0, 5).map((suggestion) => ({
      query: suggestion.title,
      year: query.year ?? suggestion.year ?? undefined,
      preferredType: suggestion.type ?? query.preferredType,
    }));
    const correctedMatch = await searchQueries(correctedQueries);
    if (correctedMatch) return correctedMatch;
  }
  return null;
}
