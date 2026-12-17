import { Router } from "express";
import { logger } from "../lib/logger";

const router = Router();
const TMDB_BASE = "https://api.themoviedb.org/3";

async function tmdbGet(path: string) {
  const apiKey = process.env.TMDB_API_KEY;
  if (!apiKey) throw new Error("TMDB_API_KEY not configured");
  const response = await fetch(`${TMDB_BASE}${path}?api_key=${apiKey}&language=en-US`, {
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`TMDB ${response.status}`);
  return response.json() as Promise<any>;
}

router.get("/movie-detail/:tmdbId", async (req, res) => {
  const tmdbId = typeof req.params.tmdbId === "string" ? req.params.tmdbId : "";
  if (!/^\d+$/.test(tmdbId)) {
    res.status(400).json({ error: "Invalid TMDB movie ID." });
    return;
  }
  try {
    const data = await tmdbGet(`/movie/${tmdbId}`);
    res.json({
      id: data.id,
      title: data.title,
      originalTitle: data.original_title || data.title,
      posterPath: data.poster_path ?? null,
      backdropPath: data.backdrop_path ?? null,
      releaseDate: data.release_date || "",
      runtime: data.runtime ?? null,
      rating: data.vote_average ?? 0,
      genres: (data.genres ?? []).map((genre: any) => genre.name),
      language: data.original_language || "",
      overview: data.overview || "",
      productionCountries: (data.production_countries ?? []).map((country: any) => country.name),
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
    const data = await tmdbGet(`/tv/${tmdbId}`);
    res.json({
      id: data.id,
      title: data.name,
      originalTitle: data.original_name || data.name,
      posterPath: data.poster_path ?? null,
      backdropPath: data.backdrop_path ?? null,
      firstAirDate: data.first_air_date || "",
      rating: data.vote_average ?? 0,
      genres: (data.genres ?? []).map((genre: any) => genre.name),
      language: data.original_language || "",
      overview: data.overview || "",
      numberOfSeasons: data.number_of_seasons ?? 0,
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
