import { Router } from "express";
import { assessTheaterPrint } from "../lib/theaterPrintAssessment";

const router = Router();
const WATCHMODE_BASE = "https://api.watchmode.com/v1";

const cache = new Map<string, { expiresAt: number; value: unknown }>();

function watchmodeKey(): string {
  return process.env.WATCHMODE_API_KEY || process.env.WATCHMODE_KEY || "";
}

async function watchmodeGet(path: string, params: Record<string, string>, apiKey: string) {
  const url = new URL(`${WATCHMODE_BASE}${path}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const response = await fetch(url, {
    headers: { "X-API-Key": apiKey },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    const error = new Error(`Watchmode ${response.status}`);
    (error as Error & { status?: number }).status = response.status;
    throw error;
  }
  return response.json();
}

router.get("/watchmode-release-dates", async (req, res) => {
  const tmdbId = String(req.query.tmdbId || "");
  const mediaType = String(req.query.type || "");
  const filename = String(req.query.filename || "");
  const region = String(req.query.region || process.env.WATCHMODE_REGION || "US").toUpperCase();
  if (!/^\d+$/.test(tmdbId) || !["movie", "tv"].includes(mediaType)) {
    res.status(400).json({ error: "tmdbId and type=movie|tv are required." });
    return;
  }
  if (!/^[A-Z]{2}$/.test(region)) {
    res.status(400).json({ error: "region must be a two-letter country code." });
    return;
  }
  const apiKey = watchmodeKey();
  if (!apiKey) {
    res.status(503).json({ error: "WATCHMODE_API_KEY is not configured." });
    return;
  }

  const cacheKey = `${tmdbId}:${mediaType}:${region}`;
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    res.json(cached.value);
    return;
  }

  try {
    const search = await watchmodeGet("/search/", {
      search_field: mediaType === "tv" ? "tmdb_tv_id" : "tmdb_movie_id",
      search_value: tmdbId,
    }, apiKey) as { title_results?: Array<{ id?: number; tmdb_id?: number }> };
    const title = (search.title_results || []).find((item) =>
      Number(item.tmdb_id) === Number(tmdbId)) || search.title_results?.[0];
    if (!title?.id) {
      res.status(404).json({ error: "No matching Watchmode title was found." });
      return;
    }

    const now = new Date();
    const end = new Date(now);
    end.setUTCFullYear(end.getUTCFullYear() + 5);
    const releases = await watchmodeGet("/title-release-dates", {
      start_date: "1900-01-01",
      end_date: end.toISOString().slice(0, 10),
      regions: region,
    }, apiKey) as Array<Record<string, unknown>>;
    const streamingReleases = releases.filter((release) =>
      Number(release.id) === Number(title.id) &&
      (release.type === "streaming_movie_release" || release.type === "streaming_tv_season_release"));

    let providers = new Map<number, string>();
    try {
      const sources = await watchmodeGet(`/title/${title.id}/sources/`, { regions: region }, apiKey) as Array<Record<string, unknown>>;
      providers = new Map(sources
        .filter((source) => Number.isFinite(Number(source.source_id)))
        .map((source) => [Number(source.source_id), String(source.name || "")]));
    } catch (error) {
      const status = (error as Error & { status?: number }).status;
      if (status !== 401 && status !== 403) throw error;
    }

    const earliestOttRelease = streamingReleases
      .map((release) => String(release.release_date || ""))
      .filter(Boolean)
      .sort()[0] || null;

    let theatricalDate: string | null = null;
    const tmdbKey = process.env.TMDB_API_KEY;
    if (tmdbKey) {
      try {
        const tmdbUrl = new URL(`https://api.themoviedb.org/3/${mediaType === "tv" ? "tv" : "movie"}/${tmdbId}`);
        tmdbUrl.searchParams.set("api_key", tmdbKey);
        tmdbUrl.searchParams.set("language", "en-US");
        const tmdbResponse = await fetch(tmdbUrl, { signal: AbortSignal.timeout(10000) });
        if (tmdbResponse.ok) {
          const tmdb = await tmdbResponse.json() as { release_date?: string; first_air_date?: string };
          theatricalDate = mediaType === "tv" ? null : (tmdb.release_date || null);
        }
      } catch {
        theatricalDate = null;
      }
    }

    const theaterPrintAssessment = assessTheaterPrint({
      filename,
      theatricalDate,
      ottReleaseDate: earliestOttRelease,
    });
    const value = {
      provider: "watchmode",
      watchmodeTitleId: title.id,
      region,
      theatricalDate,
      theaterPrintAssessment,
      releases: streamingReleases
        .map((release) => ({
          type: String(release.type),
          releaseDate: String(release.release_date || ""),
          releaseAt: release.release_at ? String(release.release_at) : null,
          season: release.season == null ? null : Number(release.season),
          providerId: release.provider_id == null ? null : Number(release.provider_id),
          providerName: release.provider_id == null ? null : providers.get(Number(release.provider_id)) || null,
          verificationStatus: release.verification_status ? String(release.verification_status) : null,
          lastVerified: release.last_verified ? String(release.last_verified) : null,
        }))
        .filter((release) => release.releaseDate)
        .sort((a, b) => a.releaseDate.localeCompare(b.releaseDate)),
    };
    cache.set(cacheKey, { expiresAt: Date.now() + 24 * 60 * 60 * 1000, value });
    res.json(value);
  } catch (error) {
    const status = (error as Error & { status?: number }).status;
    if (status === 401 || status === 403) {
      res.status(403).json({ error: "The configured Watchmode plan or key cannot access this endpoint." });
      return;
    }
    res.status(502).json({ error: error instanceof Error ? error.message : "Watchmode unavailable." });
  }
});

export default router;
