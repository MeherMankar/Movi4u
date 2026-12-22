export interface TmdbTitleCandidate {
  id: number;
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  release_date?: string;
  first_air_date?: string;
}

const STOP_WORDS = new Set(["a", "an", "and", "of", "the", "to", "in"]);

function normalizeTitle(value: string): string {
  return value
    .normalize("NFD")
    .replace(/([\p{Script=Latin}])\p{M}+/gu, "$1")
    .toLowerCase()
    .replace(/([\p{L}\p{N}])['’]([\p{L}\p{N}])/gu, "$1$2")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function scoreTmdbTitle(query: string, hit: TmdbTitleCandidate): number {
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
  return candidates
    .slice(0, 10)
    .filter((candidate) =>
      scoreTmdbTitle(query, candidate) >= 0.85 &&
      matchesTmdbYear(candidate, type, year),
    )
    .sort((left, right) => scoreTmdbTitle(query, right) - scoreTmdbTitle(query, left))[0] ?? null;
}
