import { Router } from "express";
import { logger } from "../lib/logger";

const router = Router();
const TMDB_BASE = "https://api.themoviedb.org/3";

async function tmdbGet(path: string, extraParams: Record<string, string> = {}) {
  const apiKey = process.env.TMDB_API_KEY;
  if (!apiKey) throw new Error("TMDB_API_KEY not configured");
  const url = new URL(`${TMDB_BASE}${path}`);
  url.searchParams.set("api_key", apiKey);
  url.searchParams.set("language", "en-US");
  for (const [key, value] of Object.entries(extraParams)) {
    url.searchParams.set(key, value);
  }
  const response = await fetch(url, {
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`TMDB ${response.status}`);
  return response.json() as Promise<any>;
}

function mapCast(credits: any) {
  return (credits?.cast ?? []).slice(0, 12).map((person: any) => ({
    id: person.id,
    name: person.name || "",
    character: person.character || "",
    profilePath: person.profile_path ?? null,
  }));
}

function mapTrailerKey(videos: any): string | null {
  const results = Array.isArray(videos?.results) ? videos.results : [];
  const yt = results.filter((v: any) => v.site === "YouTube" && v.key);
  const trailer =
    yt.find((v: any) => v.type === "Trailer" && v.official) ||
    yt.find((v: any) => v.type === "Trailer") ||
    yt[0];
  return trailer?.key ?? null;
}

function mapRecommendations(recommendations: any, fallbackType: "movie" | "tv") {
  return (recommendations?.results ?? [])
    .slice(0, 10)
    .map((item: any) => ({
      id: item.id,
      mediaType: item.media_type === "tv" || item.media_type === "movie" ? item.media_type : fallbackType,
      title: item.title || item.name || "",
      posterPath: item.poster_path ?? null,
      backdropPath: item.backdrop_path ?? null,
      releaseDate: item.release_date || item.first_air_date || "",
      rating: Number.isFinite(item.vote_average) ? item.vote_average : 0,
      language: item.original_language || "",
    }))
    .filter((item: any) => item.id && item.title);
}

router.get("/movie-detail/:tmdbId", async (req, res) => {
  const tmdbId = typeof req.params.tmdbId === "string" ? req.params.tmdbId : "";
  if (!/^\d+$/.test(tmdbId)) {
    res.status(400).json({ error: "Invalid TMDB movie ID." });
    return;
  }
  try {
    const data = await tmdbGet(`/movie/${tmdbId}`, {
      append_to_response: "credits,videos,recommendations",
    });
    const directorEntry = (data.credits?.crew ?? []).find((person: any) => person.job === "Director");
    res.json({
      id: data.id,
      title: data.title,
      originalTitle: data.original_title || data.title,
      tagline: data.tagline || "",
      posterPath: data.poster_path ?? null,
      backdropPath: data.backdrop_path ?? null,
      releaseDate: data.release_date || "",
      runtime: data.runtime ?? null,
      rating: data.vote_average ?? 0,
      genres: (data.genres ?? []).map((genre: any) => genre.name),
      language: data.original_language || "",
      overview: data.overview || "",
      productionCountries: (data.production_countries ?? []).map((country: any) => country.name),
      director: directorEntry?.name || "",
      cast: mapCast(data.credits),
      trailerKey: mapTrailerKey(data.videos),
      recommendations: mapRecommendations(data.recommendations, "movie"),
    });
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : "TMDB unavailable." });
  }
});

router.get("/tv-detail/:tmdbId", async (req, res) => {
  const tmdbId = typeof req.params.tmdbId === "string" ? req.params.tmdbId : "";
  if (!/^\d+$/.test(tmdbId)) {
    res.status(400).json({ error: "Invalid TMDB TV ID." });
    return;
  }
  try {
    const data = await tmdbGet(`/tv/${tmdbId}`, {
      append_to_response: "credits,videos,recommendations",
    });
    const creators = (data.created_by ?? []).map((person: any) => person.name).filter(Boolean);
    res.json({
      id: data.id,
      title: data.name,
      originalTitle: data.original_name || data.name,
      tagline: data.tagline || "",
      posterPath: data.poster_path ?? null,
      backdropPath: data.backdrop_path ?? null,
      firstAirDate: data.first_air_date || "",
      rating: data.vote_average ?? 0,
      genres: (data.genres ?? []).map((genre: any) => genre.name),
      language: data.original_language || "",
      overview: data.overview || "",
      numberOfSeasons: data.number_of_seasons ?? 0,
      director: creators.join(", "),
      cast: mapCast(data.credits),
      trailerKey: mapTrailerKey(data.videos),
      recommendations: mapRecommendations(data.recommendations, "tv"),
      seasons: (data.seasons ?? []).filter((season: any) => season.season_number > 0).map((season: any) => ({
        seasonNumber: season.season_number,
        name: season.name,
        episodeCount: season.episode_count,
        posterPath: season.poster_path,
      })),
    });
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : "TMDB unavailable." });
  }
});

router.get("/series-info", async (req, res) => {
  const { tmdbId } = req.query as Record<string, string>;
  const apiKey = process.env.TMDB_API_KEY;
  if (!apiKey) { res.status(503).json({ error: "TMDB_API_KEY not configured" }); return; }
  if (!tmdbId)  { res.status(400).json({ error: "Missing tmdbId" }); return; }

  try {
    const r = await fetch(
      `${TMDB_BASE}/tv/${tmdbId}?api_key=${apiKey}&language=en-US`,
      { signal: AbortSignal.timeout(10000) }
    );
    if (!r.ok) { res.status(r.status).json({ error: `TMDB ${r.status}` }); return; }
    const data = await r.json() as any;
    res.json({
      number_of_seasons: data.number_of_seasons ?? 0,
      seasons: (data.seasons ?? [])
        .filter((s: any) => s.season_number > 0)
        .map((s: any) => ({
          season_number:  s.season_number,
          name:           s.name,
          episode_count:  s.episode_count,
          poster_path:    s.poster_path ?? null,
          air_date:       s.air_date ?? null,
        })),
    });
  } catch (err: any) {
    logger.warn({ err: err.message }, "series-info error");
    res.status(502).json({ error: err.message });
  }
});

router.get("/season-episodes", async (req, res) => {
  const { tmdbId, season } = req.query as Record<string, string>;
  const apiKey = process.env.TMDB_API_KEY;
  if (!apiKey) { res.status(503).json({ error: "TMDB_API_KEY not configured" }); return; }
  if (!tmdbId || !season) { res.status(400).json({ error: "Missing tmdbId or season" }); return; }

  try {
    const r = await fetch(
      `${TMDB_BASE}/tv/${tmdbId}/season/${season}?api_key=${apiKey}&language=en-US`,
      { signal: AbortSignal.timeout(10000) }
    );
    if (!r.ok) { res.status(r.status).json({ error: `TMDB ${r.status}` }); return; }
    const data = await r.json() as any;
    res.json({
      episodes: (data.episodes ?? []).map((e: any) => ({
        episode_number: e.episode_number,
        name:           e.name,
        overview:       e.overview ?? "",
        still_path:     e.still_path ?? null,
        runtime:        e.runtime ?? null,
        air_date:       e.air_date ?? null,
      })),
    });
  } catch (err: any) {
    logger.warn({ err: err.message }, "season-episodes error");
    res.status(502).json({ error: err.message });
  }
});

export default router;
