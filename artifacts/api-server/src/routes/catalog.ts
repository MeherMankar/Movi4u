import { Router } from "express";
import { logger } from "../lib/logger";
import { upsertMediaItem } from "@workspace/db/mongo";
import { isImdbKitEnabled, searchImdbKitCandidates } from "@workspace/imdb-kit-client";
import {
  findBestTmdbMatch,
  rankTmdbTokenMatches,
  selectTmdbMatch,
  tmdbSearchTerms,
} from "../lib/tmdbMatch";

const router = Router();
const TMDB_BASE = "https://api.themoviedb.org/3";
const mediaTypes = ["movie", "tv"] as const;
const categories = ["trending", "popular", "latest"] as const;

type MediaType = (typeof mediaTypes)[number];
type CatalogCategory = (typeof categories)[number];

interface TmdbResult {
  id: number;
  title?: string;
  name?: string;
  overview?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  release_date?: string;
  first_air_date?: string;
  vote_average?: number;
  original_language?: string;
  genre_ids?: number[];
}

interface TmdbPage {
  results?: TmdbResult[];
  page?: number;
  total_pages?: number;
  total_results?: number;
}

interface TmdbGenres {
  genres?: Array<{ id: number; name: string }>;
}

function isOneOf<T extends readonly string[]>(value: unknown, values: T): value is T[number] {
  return typeof value === "string" && values.includes(value);
}

function parsePage(value: unknown): number | null {
  if (value === undefined) return 1;
  if (typeof value !== "string" || !/^\d+$/.test(value)) return null;
  const page = Number(value);
  return Number.isSafeInteger(page) && page >= 1 && page <= 500 ? page : null;
}

async function fetchTmdb<T>(path: string, params: URLSearchParams, apiKey: string): Promise<T> {
  const url = new URL(`${TMDB_BASE}/${path}`);
  url.searchParams.set("api_key", apiKey);
  for (const [key, value] of params) url.searchParams.set(key, value);

  const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`TMDB returned ${response.status}`);
  return response.json() as Promise<T>;
}

router.get("/catalog", async (req, res) => {
  const typeValue = req.query.type === undefined ? "movie" : req.query.type;
  const categoryValue = req.query.category === undefined ? "trending" : req.query.category;
  if (!isOneOf(typeValue, mediaTypes)) {
    res.status(400).json({ error: "type must be movie or tv." });
    return;
  }
  if (!isOneOf(categoryValue, categories)) {
    res.status(400).json({ error: "category must be trending, popular, or latest." });
    return;
  }

  const page = parsePage(req.query.page);
  if (page === null) {
    res.status(400).json({ error: "page must be an integer from 1 to 500." });
    return;
  }

  const queryValue = req.query.query === undefined ? "" : req.query.query;
  if (typeof queryValue !== "string" || queryValue.length > 120) {
    res.status(400).json({ error: "query must be a string of 120 characters or fewer." });
    return;
  }
  const query = queryValue.trim();

  const languageValue = req.query.language;
  if (languageValue !== undefined && (typeof languageValue !== "string" || !/^[a-z]{2}$/.test(languageValue))) {
    res.status(400).json({ error: "language must be a two-letter language code." });
    return;
  }

  const genreValue = req.query.genreId;
  if (genreValue !== undefined && (typeof genreValue !== "string" || !/^\d{1,5}$/.test(genreValue) || Number(genreValue) < 1)) {
    res.status(400).json({ error: "genreId must be a positive integer." });
    return;
  }
  if (query && (languageValue !== undefined || genreValue !== undefined)) {
    res.status(400).json({ error: "Search queries cannot be combined with language or genre filters." });
    return;
  }

  const apiKey = process.env.TMDB_API_KEY;
  if (!apiKey) {
    res.status(503).json({ error: "The catalog requires TMDB_API_KEY to be configured." });
    return;
  }

  const params = new URLSearchParams({
    language: "en-US",
    page: String(page),
  });
  let path: string;

  if (query) {
    path = `search/${typeValue}`;
    params.set("query", query);
    params.set("include_adult", "false");
  } else if (categoryValue === "trending" && !languageValue && !genreValue) {
    path = `trending/${typeValue}/week`;
  } else {
    path = `discover/${typeValue}`;
    if (categoryValue === "latest") {
      const dateField = typeValue === "movie" ? "primary_release_date" : "first_air_date";
      params.set("sort_by", `${dateField}.desc`);
      params.set(`${dateField}.lte`, new Date().toISOString().slice(0, 10));
      params.set("vote_count.gte", "10");
    } else {
      params.set("sort_by", "popularity.desc");
    }
    if (languageValue) params.set("with_original_language", languageValue);
    if (genreValue) params.set("with_genres", genreValue);
  }

  try {
    let data = await fetchTmdb<TmdbPage>(path, params, apiKey);
    if (query && page === 1 && !selectTmdbMatch(data.results ?? [], query, typeValue)) {
      const terms = tmdbSearchTerms(query);
      const termResults = await Promise.all(terms.map(async (term) => {
        const searchParams = new URLSearchParams({
          language: "en-US",
          page: "1",
          query: term,
          include_adult: "false",
        });
        try {
          return (await fetchTmdb<TmdbPage>(
            `search/${typeValue}`,
            searchParams,
            apiKey,
          )).results ?? [];
        } catch (error) {
          logger.warn(
            { err: error instanceof Error ? error.message : String(error), term },
            "TMDB word fallback search failed",
          );
          return [];
        }
      }));
      const candidates = new Map<number, TmdbResult>();
      for (const result of termResults.flat()) {
        if (Number.isSafeInteger(result.id)) candidates.set(result.id, result);
      }
      const matches = rankTmdbTokenMatches([...candidates.values()], query);
      if (matches.length) {
        data = { results: matches, page: 1, total_pages: 1, total_results: matches.length };
      } else if (isImdbKitEnabled()) {
        try {
          const match = await findBestTmdbMatch(
            [{ query, preferredType: typeValue }],
            async (searchQuery, searchType) => {
              if (searchType !== typeValue) return [];
              if (searchQuery === query) return data.results ?? [];
              const searchParams = new URLSearchParams({
                language: "en-US",
                page: "1",
                query: searchQuery,
                include_adult: "false",
              });
              return (await fetchTmdb<TmdbPage>(
                `search/${searchType}`,
                searchParams,
                apiKey,
              )).results ?? [];
            },
            (searchQuery, isSeries) =>
              searchImdbKitCandidates(searchQuery, { isSeries, enabled: true }),
          );
          if (match) {
            data = { results: [match.hit], page: 1, total_pages: 1, total_results: 1 };
          }
        } catch (error) {
          logger.warn(
            { err: error instanceof Error ? error.message : String(error), query },
            "IMDbKit typo-correction search failed",
          );
        }
      }
    }

    const results = (data.results ?? [])
      .filter((item) => Number.isSafeInteger(item.id))
      .map((item) => ({
        id: item.id,
        title: item.title || item.name || "",
        overview: item.overview || "",
        posterPath: item.poster_path ?? null,
        backdropPath: item.backdrop_path ?? null,
        releaseDate: item.release_date || item.first_air_date || "",
        voteAverage: Number.isFinite(item.vote_average) ? item.vote_average : 0,
        originalLanguage: item.original_language || "",
        genreIds: item.genre_ids ?? [],
      }))
      .filter((item) => item.title.length > 0);

    await Promise.all(results.map((item) => upsertMediaItem({
      tmdbId: item.id,
      mediaType: typeValue,
      title: item.title,
      releaseYear: item.releaseDate ? Number(item.releaseDate.slice(0, 4)) : undefined,
      posterPath: item.posterPath,
      metadata: {
        overview: item.overview,
        voteAverage: item.voteAverage,
        originalLanguage: item.originalLanguage,
        genreIds: item.genreIds,
      },
    }))).catch((error) => {
      logger.warn({ err: error instanceof Error ? error.message : String(error) }, "catalog MongoDB upsert failed");
    });

    res.json({
      results,
      page: data.page ?? page,
      totalPages: Math.min(data.total_pages ?? 1, 500),
      totalResults: data.total_results ?? results.length,
    });
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : String(error) }, "catalog request failed");
    res.status(502).json({ error: "The catalog provider is temporarily unavailable." });
  }
});

router.get("/catalog/genres", async (req, res) => {
  const typeValue = req.query.type === undefined ? "movie" : req.query.type;
  if (!isOneOf(typeValue, mediaTypes)) {
    res.status(400).json({ error: "type must be movie or tv." });
    return;
  }

  const apiKey = process.env.TMDB_API_KEY;
  if (!apiKey) {
    res.status(503).json({ error: "The catalog requires TMDB_API_KEY to be configured." });
    return;
  }

  try {
    const data = await fetchTmdb<TmdbGenres>(
      `genre/${typeValue}/list`,
      new URLSearchParams({ language: "en-US" }),
      apiKey,
    );
    res.json({
      genres: (data.genres ?? []).filter((genre) => Number.isSafeInteger(genre.id) && genre.name),
    });
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : String(error) }, "catalog genres request failed");
    res.status(502).json({ error: "The catalog provider is temporarily unavailable." });
  }
});

export default router;
