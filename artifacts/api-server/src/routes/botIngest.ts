/**
 * POST /api/bot/ingest
 *
 * Owner-only endpoint (Bot-API-Key auth) that:
 *  1. Sends the supplied URL to the bypass API → gets DDL/stream links
 *  2. Auto-detects the movie/series via TMDB using the filename/title returned
 *  3. Upserts a mediaItem + creates a mediaSource for each resolved link
 *  4. Returns the saved media + sources
 *
 * Auth: X-Bot-Key: <BOT_INGEST_KEY> header (set BOT_INGEST_KEY in env)
 *
 * Request body:
 *  {
 *    url:         string,            // the link to bypass (required)
 *    tmdbId?:     number,            // skip auto-detect if you already know it
 *    mediaType?:  "movie"|"tv",      // hint for TMDB search (default: "movie")
 *    quality?:    string,            // e.g. "1080p" – applied to all saved sources
 *    language?:   string,            // e.g. "en"
 *    force?:      boolean            // bypass cache (default false)
 *  }
 */

import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import { bypassUrl, isSupportedBypassHostLabel } from "../lib/bypassClient";
import { resolveBypassLinks } from "../lib/bypassResolution";
import { refreshSourcesForProvider } from "../lib/bulkSourceRefresh";
import {
  MediaSourceRefreshError,
  refreshMediaSources,
  saveResolvedSources,
} from "../lib/mediaSourceRefresh";
import {
  upsertMediaItem,
  updateMediaSource,
  getMediaItemByTmdbId,
  getMediaSourcesByOriginHost,
  isDuplicateKeyError,
} from "@workspace/db/mongo";
import { assertPublicDestination, DirectMediaAdapter } from "../lib/sourceAdapters";
import { findBestTmdbMatch } from "../lib/tmdbMatch";
import { assessTheaterPrint } from "../lib/theaterPrintAssessment";
import { isCamOrTheaterPrint } from "../lib/sourceMetadata";
import { logger } from "../lib/logger";
import { isImdbKitEnabled, searchImdbKitCandidates } from "@workspace/imdb-kit-client";
import { cacheKeyFor, getOrSetCachedJson } from "../lib/redisCache";

const router: IRouter = Router();

// ── Bot key auth ──────────────────────────────────────────────────────────────
function requireBotKey(req: Request, res: Response, next: () => void): void {
  const key = process.env.BOT_INGEST_KEY;
  if (!key) {
    res.status(503).json({ error: "BOT_INGEST_KEY is not configured on the server." });
    return;
  }
  const supplied =
    (typeof req.headers["x-bot-key"] === "string" ? req.headers["x-bot-key"] : "") ||
    (typeof req.headers.authorization === "string"
      ? req.headers.authorization.replace(/^Bearer\s+/i, "")
      : "");
  if (!supplied || supplied !== key) {
    res.status(401).json({ error: "Invalid or missing bot API key." });
    return;
  }
  next();
}

router.post("/bot/download-links", requireBotKey, async (req, res) => {
  const parsed = z.object({
    provider: z.string().trim().min(1).max(50).regex(/^[a-z0-9-]+$/i),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Provide a supported provider host label." });
    return;
  }

  const provider = parsed.data.provider.toLowerCase();
  if (!isSupportedBypassHostLabel(provider)) {
    res.status(400).json({ error: `Unsupported bypass provider "${provider}".` });
    return;
  }

  try {
    const sources = await getMediaSourcesByOriginHost(provider);
    const adapter = new DirectMediaAdapter();
    const result = await refreshSourcesForProvider(sources, provider, {
      bypass: (url) => bypassUrl(url, { force: true }),
      ensurePublic: (url) => assertPublicDestination(url),
      resolveDirect: async (url, quality) => {
        const source = await adapter.resolve(url, quality);
        return adapter.validate(source);
      },
      updateSource: (id, changes) => updateMediaSource(id, changes),
    });

    res.json({
      provider,
      matched: result.matched,
      updated: result.updated,
      unchanged: result.unchanged,
      failed: result.failed.length,
      deferred: result.deferred,
      stoppedReason: result.stoppedReason,
      failures: result.failed.slice(0, 20),
    });
  } catch (error) {
    logger.error(
      { err: error instanceof Error ? error.message : String(error), provider },
      "bulk provider link refresh failed",
    );
    res.status(500).json({ error: "Could not refresh the provider's source links." });
  }
});

// ── Catalog source refresh (bot key auth, same pipeline as owner refresh) ────
const refreshSourcesSchema = z.object({
  mediaId: z.string().trim().min(1).max(100).optional(),
  tmdbId: z.number().int().positive().optional(),
  force: z.boolean().default(false),
}).refine((data) => Boolean(data.mediaId || data.tmdbId), {
  message: "Provide a mediaId or tmdbId.",
});

router.post("/bot/refresh-sources", requireBotKey, async (req, res) => {
  const parsed = refreshSourcesSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request.", details: parsed.error.flatten() });
    return;
  }
  try {
    res.json(await refreshMediaSources(parsed.data));
  } catch (error) {
    if (error instanceof MediaSourceRefreshError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    logger.error(
      { err: error instanceof Error ? error.message : String(error) },
      "bot catalog source refresh failed",
    );
    res.status(502).json({ error: "Could not refresh sources for this media item." });
  }
});

// ── TMDB helpers ──────────────────────────────────────────────────────────────
const TMDB_BASE = "https://api.themoviedb.org/3";
const TMDB_KEY = process.env.TMDB_API_KEY ?? "";
const TMDB_IMG = "https://image.tmdb.org/t/p/w500";
const WATCHMODE_BASE = "https://api.watchmode.com/v1";

async function watchmodeOttReleaseDate(tmdbId: number, type: "movie" | "tv", region: string): Promise<string | null> {
  const apiKey = process.env.WATCHMODE_API_KEY || process.env.WATCHMODE_KEY;
  if (!apiKey) return null;
  return getOrSetCachedJson(
    cacheKeyFor("watchmode-release", `${tmdbId}:${type}:${region}`),
    6 * 60 * 60,
    async () => {
      const searchUrl = new URL(`${WATCHMODE_BASE}/search/`);
      searchUrl.searchParams.set("search_field", type === "tv" ? "tmdb_tv_id" : "tmdb_movie_id");
      searchUrl.searchParams.set("search_value", String(tmdbId));
      const searchResponse = await fetch(searchUrl, {
        headers: { "X-API-Key": apiKey },
        signal: AbortSignal.timeout(15000),
      });
      if (!searchResponse.ok) return null;
      const search = await searchResponse.json() as { title_results?: Array<{ id?: number; tmdb_id?: number }> };
      const title = (search.title_results || []).find((item) => Number(item.tmdb_id) === tmdbId) || search.title_results?.[0];
      if (!title?.id) return null;

      const end = new Date();
      end.setUTCFullYear(end.getUTCFullYear() + 5);
      const releasesUrl = new URL(`${WATCHMODE_BASE}/title-release-dates`);
      releasesUrl.searchParams.set("start_date", "1900-01-01");
      releasesUrl.searchParams.set("end_date", end.toISOString().slice(0, 10));
      releasesUrl.searchParams.set("regions", region);
      const releasesResponse = await fetch(releasesUrl, {
        headers: { "X-API-Key": apiKey },
        signal: AbortSignal.timeout(15000),
      });
      if (!releasesResponse.ok) return null;
      const releases = await releasesResponse.json() as Array<Record<string, unknown>>;
      return releases
        .filter((release) =>
          Number(release.id) === Number(title.id) &&
          (release.type === "streaming_movie_release" || release.type === "streaming_tv_season_release"))
        .map((release) => String(release.release_date || ""))
        .filter(Boolean)
        .sort()[0] || null;
    },
    (releaseDate) => releaseDate !== null,
  );
}

async function tmdbSearch(query: string, type: "movie" | "tv", year?: number): Promise<TmdbResult[]> {
  if (!TMDB_KEY) throw new Error("TMDB_API_KEY is not configured.");
  const key = cacheKeyFor("tmdb-search", `${type}:${year || ""}:${query.trim().toLowerCase()}`);
  return getOrSetCachedJson(key, 24 * 60 * 60, async () => {
    const url = new URL(`${TMDB_BASE}/search/${type}`);
    url.searchParams.set("api_key", TMDB_KEY);
    url.searchParams.set("query", query);
    url.searchParams.set("language", "en-US");
    url.searchParams.set("page", "1");
    if (year) url.searchParams.set(type === "tv" ? "first_air_date_year" : "year", String(year));
    const res = await fetch(url.toString(), { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`TMDB search failed (HTTP ${res.status}).`);
    const data = await res.json() as { results?: TmdbResult[] };
    return Array.isArray(data.results) ? data.results : [];
  });
}

async function tmdbById(tmdbId: number, type: "movie" | "tv"): Promise<TmdbResult | null> {
  if (!TMDB_KEY) throw new Error("TMDB_API_KEY is not configured.");
  return getOrSetCachedJson(
    cacheKeyFor("tmdb-title", `${type}:${tmdbId}`),
    24 * 60 * 60,
    async () => {
      const url = `${TMDB_BASE}/${type}/${tmdbId}?api_key=${TMDB_KEY}&language=en-US`;
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`TMDB lookup failed (HTTP ${res.status}).`);
      return await res.json() as TmdbResult;
    },
  );
}

interface TmdbResult {
  id: number;
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  release_date?: string;
  first_air_date?: string;
  overview?: string;
  poster_path?: string | null;
  vote_average?: number;
  genre_ids?: number[];
}

/**
 * Extract a clean search title from a raw filename or page title.
 *
 * Examples handled:
 *   "Inception (2010) 1080p BluRay"         → "Inception"
 *   "The.Dark.Knight.2008.1080p"             → "The Dark Knight"
 *   "Avengers Endgame 2019 Hindi Dubbed"     → "Avengers Endgame"
 *   "Breaking.Bad.S01E01.1080p"              → "Breaking Bad"  (TV)
 *   "Google Drive Files Sharing Platform"    → null (generic hosting title)
 */
export function extractSearchTitle(raw: string | undefined): string | null {
  if (!raw || raw.length < 2) return null;

  if (/^https?:\/\//i.test(raw.trim())) return null;
  const compact = raw.trim().replace(/[\s._-]/g, "");
  const hasMediaExtension = /\.(?:mkv|mp4|avi|mov|wmv|flv|webm|ts)(?:$|[?#])/i.test(raw.trim());
  const hasReleaseYear = /\b(?:19|20)\d{2}\b/.test(raw);
  if (/^[a-z0-9]{12,}$/i.test(compact) && !hasMediaExtension && !hasReleaseYear) return null;
  if (/^[a-f\d]{8,}$/i.test(raw.trim()) && !raw.includes(" ")) return null;

  // Strip common generic hosting page titles, button labels, and UI text that
  // appear as link names / anchor text on DDL sites and Telegram channel posts.
  // These would otherwise produce false TMDB matches because TMDB has real
  // entries with these exact titles.
  const generics = [
    // Hosting / download page boilerplate
    "google drive files sharing platform",
    "gdrive",
    "file sharing",
    "download page",
    "index of",
    "untitled",
    "unknown",
    "hubcloud",
    "hubdrive",
    // Site button/anchor labels (hblinks, multicloudlinks, hdhub4u, etc.)
    "watch free online",
    "watch online",
    "watch now",
    "download",
    "download links",
    "direct download",
    "turbo download",
    "click here to download",
    "click here to unsubscribe",
    "click here",
    "download link",
    "download now",
    "fast download",
    "instant download",
    "mirror",
    "server",
    "server 1",
    "server 2",
    "source",
    // Mirror labels (gdflix mirror, gdbazar mirror, etc.)
    "gdflix mirror",
    "gdbazar mirror",
    "pixeldrain mirror",
    "filepress mirror",
    "vikingfile mirror",
    "hubcloud mirror",
    "hubdrive mirror",
    "r2 download",
    "turbo download (r2)",
    // Quality-only labels  (e.g. "480p⚡[400MB]", "720p x264 [1GB]")
    "sample",
    "trailer",
    "preview",
    // Channel post meta lines
    "episode 1",
    "episode 2",
    "episode 3",
    "episode",
    "part 1",
    "part 2",
    "new on",
    "contact admin",
    "join telegram",
    "telegram",
    "join channel",
    "subscribe",
    "unsubscribe",
    "b",        // single-letter non-title
    // Generic UI strings that appear in page titles
    "download links - multicloud",
    "multicloud",
  ];
  const lower = raw.toLowerCase().trim();
  // Exact match against the full blocklist
  if (generics.some((g) => lower === g)) return null;
  // Infix match for patterns ≥ 5 chars (avoid blocking real short titles on exact-only matches)
  const infixGenerics = generics.filter((g) => g.length >= 5);
  if (infixGenerics.some((g) => lower.includes(g))) return null;

  // Reject strings that look purely like quality/size specs:
  // "480p⚡[400MB]", "720p x264 [1GB]", "1080p x264 [2.3GB]"
  if (/^[\d]+p[\s\W]/.test(lower)) return null;
  // Reject anything that is purely emoji + text with no alphanumeric title content
  if (/^[^\p{L}\p{N}]+$/u.test(raw.replace(/\s/g, ""))) return null;

  let title = raw
    .replace(/^@[\w]{3,}\s*[-–—:|]\s*/u, "")
    .replace(/\.(mkv|mp4|avi|mov|wmv|flv|webm|ts)$/i, "")  // remove extension
    .replace(/[\[\(]\d{4}[\]\)].*$/i, "")                   // strip year and everything after
    .replace(/\b(1080p|720p|480p|2160p|4k|hdr|bluray|webrip|web-dl|dvdrip|hdcam|hindi|english|dubbed|sub|season|complete|pack|s\d{1,2}e\d{1,2})\b.*/i, "")
    .replace(/[._]/g, " ")                                   // dots/underscores → spaces
    .replace(/\s+/g, " ")
    .trim();

  // Extract year if present to help with disambiguation
  const yearMatch = raw.match(/\b(19\d{2}|20\d{2})\b/);
  if (yearMatch) {
    title = title.replace(new RegExp(`\\b${yearMatch[1]}\\b\\s+uncut\\b`, "i"), yearMatch[1]);
    // Keep year for TMDB search accuracy but strip it from the title
    title = title.replace(yearMatch[1], "").trim();
  }

  return title.length >= 2 ? title : null;
}

function extractUrlTitle(rawUrl: string): string | undefined {
  try {
    const url = new URL(rawUrl);
    const segment = url.searchParams.get("filename") ||
      url.searchParams.get("file_name") ||
      url.searchParams.get("name") ||
      url.searchParams.get("title") ||
      url.pathname.split("/").filter(Boolean).pop();
    if (!segment) return undefined;
    return decodeURIComponent(segment)
      .replace(/\.(mkv|mp4|avi|mov|wmv|flv|webm|ts)$/i, "")
      .replace(/[-_.]+/g, " ");
  } catch {
    return undefined;
  }
}

function extractYear(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const m = raw.match(/\b(19\d{2}|20\d{2})\b/);
  return m ? Number(m[1]) : undefined;
}

// ── Ingest schema ─────────────────────────────────────────────────────────────
const ingestSchema = z.object({
  url: z.string().url("url must be a valid HTTP(S) URL"),
  tmdbId: z.number().int().positive().optional(),
  titleHint: z.string().trim().max(1000).optional(),
  mediaType: z.enum(["movie", "tv"]).default("movie"),
  quality: z.string().trim().max(50).optional(),
  language: z.string().trim().max(20).optional(),
  force: z.boolean().default(false),
});

// ── Route ─────────────────────────────────────────────────────────────────────
router.post("/bot/ingest", requireBotKey, async (req, res) => {
  const parsed = ingestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request.", details: parsed.error.flatten() });
    return;
  }

  const {
    url,
    tmdbId: hintTmdbId,
    titleHint,
    mediaType,
    quality: hintQuality,
    language,
    force,
  } = parsed.data;
  if (!TMDB_KEY) {
    res.status(503).json({ error: "TMDB_API_KEY is required to approve catalog entries." });
    return;
  }

  let publicUrl: URL;
  try {
    publicUrl = await assertPublicDestination(url);
  } catch (err) {
    res.status(422).json({
      error: err instanceof Error ? err.message : "URL is not a public HTTP(S) destination.",
    });
    return;
  }

  // ── 1. Call bypass API ────────────────────────────────────────────────────
  let bypassResult;
  try {
    bypassResult = await bypassUrl(url, { force });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message === "Bypass queue is full; retry this link shortly.") {
      res.setHeader("Retry-After", "5");
      res.status(503).json({ error: message });
      return;
    }
    res.status(502).json({ error: `Bypass API unreachable: ${message}` });
    return;
  }

  if (!bypassResult.success && bypassResult.errorCode === "unsupported_host") {
    const fileName = extractUrlTitle(publicUrl.toString());
    bypassResult = {
      success: true,
      service: "direct",
      title: undefined,
      fileName,
      fileSize: undefined,
      links: [{ url: publicUrl.toString(), fileName }],
      executionTime: "",
    };
  }

  if (!bypassResult.success) {
    res.status(422).json({
      error: `Bypass failed: ${bypassResult.error}`,
      errorCode: bypassResult.errorCode,
      service: bypassResult.service,
    });
    return;
  }

  if (!bypassResult.links.length) {
    res.status(422).json({
      error: "Bypass API returned no downloadable links for this URL.",
      service: bypassResult.service,
      title: bypassResult.title,
    });
    return;
  }

  const adapter = new DirectMediaAdapter();
  const bypassResolution = await resolveBypassLinks(bypassResult.links, {
    bypass: (candidateUrl) => bypassUrl(candidateUrl, { force }),
    ensurePublic: (candidateUrl) => assertPublicDestination(candidateUrl),
    resolveDirect: async (candidateUrl, candidateQuality) => {
      const source = await adapter.resolve(candidateUrl, candidateQuality);
      return adapter.validate(source);
    },
  });
  if (!bypassResolution.resolved.length) {
    res.status(422).json({
      error: "Bypass did not resolve any links to direct downloadable media.",
      service: bypassResult.service,
      failed: bypassResolution.failed.slice(0, 10),
    });
    return;
  }
  bypassResult = {
    ...bypassResult,
    links: bypassResolution.resolved.map(({ link }) => link),
  };

  const releaseMetadata = [
    bypassResult.fileName,
    bypassResult.title,
    ...bypassResult.links.flatMap((link) => [link.fileName, link.name, link.quality]),
  ];
  if (isCamOrTheaterPrint(...releaseMetadata)) {
    res.status(422).json({
      error: "Cam and theatrical-print sources are not accepted.",
    });
    return;
  }

  // ── 2. Auto-detect TMDB ───────────────────────────────────────────────────
  let tmdb: TmdbResult | null = null;
  let tmdbType: "movie" | "tv" = mediaType;

  try {
    if (hintTmdbId) {
      tmdb = await tmdbById(hintTmdbId, mediaType);
    }

    if (!tmdb) {
      const titleHintCandidates = (titleHint || "")
        .split(/\r?\n/u)
        .map((line) => line.replace(/https?:\/\/\S+/giu, " ").trim())
        // Drop lines that are purely size/quality labels, emoji decorations,
        // or action phrases that have no movie title content.
        .filter((line) => {
          const stripped = line.replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
          if (!stripped || stripped.length < 3) return false;
          // Drop lines that start with a resolution (480p, 720p, 1080p, 2160p)
          if (/^\d{3,4}p\b/i.test(stripped)) return false;
          // Drop lines that are purely size specs (400MB, 1GB, 2.3GB)
          if (/^\d+(\.\d+)?\s*(mb|gb|tb)\b/i.test(stripped)) return false;
          // Drop lines that are entirely uppercase and ≤ 4 words (site callout labels)
          const words = stripped.split(/\s+/);
          if (words.length <= 4 && stripped === stripped.toUpperCase() && /[A-Z]/.test(stripped)) return false;
          return true;
        })
        .filter(Boolean);
      const rawTitleCandidates = [
        ...titleHintCandidates,
        bypassResult.fileName,
        bypassResult.title,
        // link.fileName is a media filename (useful); link.name is a button/anchor
        // label like "Turbo Download (R2)" or "GDbazar Mirror" — never a movie title.
        ...bypassResult.links.flatMap((link) => [link.fileName]),
        extractUrlTitle(publicUrl.toString()),
      ];
      const candidates = rawTitleCandidates
        .filter((candidate): candidate is string => typeof candidate === "string")
        .map((candidate) => ({
          query: extractSearchTitle(candidate),
          year: extractYear(candidate),
          isSeries: /\b(?:s\d{1,2}|season\s*\d|e\d{1,2}|\d+x\d+)\b/i.test(candidate),
        }))
        .filter((candidate): candidate is { query: string; year: number | undefined; isSeries: boolean } =>
          Boolean(candidate.query),
        )
        .filter((candidate, index, all) =>
          all.findIndex((other) => other.query.toLowerCase() === candidate.query.toLowerCase()) === index,
        )
        .slice(0, 5);

      if (candidates.length) {
        const searchImdb = isImdbKitEnabled()
          ? async (query: string, isSeries: boolean) => {
              try {
                return await getOrSetCachedJson(
                  cacheKeyFor("imdbkit-search", `${isSeries ? "tv" : "movie"}:${query.trim().toLowerCase()}`),
                  24 * 60 * 60,
                  () => searchImdbKitCandidates(query, { isSeries, enabled: true }),
                );
              } catch (error) {
                logger.warn(
                  { err: error instanceof Error ? error.message : String(error) },
                  "IMDbKit fallback title search failed",
                );
                return [];
              }
            }
          : undefined;
        const match = await findBestTmdbMatch(
          candidates.map((candidate) => ({
            query: candidate.query,
            year: candidate.year,
            preferredType: candidate.isSeries ? "tv" : mediaType,
          })),
          tmdbSearch,
          searchImdb,
        );
        if (match) {
          tmdb = match.hit;
          tmdbType = match.type;
        }
      }
    }
  } catch (err) {
    res.status(503).json({
      error: `TMDB verification is unavailable: ${err instanceof Error ? err.message : String(err)}`,
    });
    return;
  }

  if (!tmdb?.id) {
    res.status(422).json({
      error: "No confident TMDB match was found; this link was not added to the catalog.",
    });
    return;
  }

  if (process.env.WATCHMODE_API_KEY || process.env.WATCHMODE_KEY) {
    try {
      const ottReleaseDate = await watchmodeOttReleaseDate(
        tmdb.id,
        tmdbType,
        String(process.env.WATCHMODE_REGION || "US").toUpperCase(),
      );
      const theatricalDate = tmdbType === "movie" ? (tmdb.release_date || null) : null;
      const assessment = assessTheaterPrint({
        filename: releaseMetadata.filter((value): value is string => typeof value === "string").join(" "),
        theatricalDate,
        ottReleaseDate,
      });
      if (assessment.action === "reject") {
        res.status(422).json({
          error: "Cam/theatrical-print risk was too high; this title was not added to the catalog.",
          theaterPrintAssessment: assessment,
        });
        return;
      }
    } catch (error) {
      console.warn("[bot ingest] theater-print assessment failed:", error instanceof Error ? error.message : error);
    }
  }

  // ── 3. Build mediaItem fields ──────────────────────────────────────────────
  const resolvedType = tmdbType;

  const title =
    tmdb.title ?? tmdb.name ?? tmdb.original_title ?? tmdb.original_name;
  if (!title) {
    res.status(422).json({
      error: "TMDB returned a match without a usable title; this link was not added to the catalog.",
    });
    return;
  }

  const releaseYear =
    Number((tmdb.release_date ?? tmdb.first_air_date ?? "").slice(0, 4)) ||
    extractYear(bypassResult.fileName ?? bypassResult.title ?? bypassResult.links[0]?.fileName);

  const posterPath = tmdb?.poster_path ? `${TMDB_IMG}${tmdb.poster_path}` : null;

  // ── 4. Upsert mediaItem ───────────────────────────────────────────────────
  let mediaItem = await getMediaItemByTmdbId(tmdb.id, resolvedType);
  if (!mediaItem) {
    try {
      mediaItem = await upsertMediaItem({
        tmdbId: tmdb.id,
        mediaType: resolvedType,
        title,
        releaseYear,
        posterPath,
        metadata: {
          overview: tmdb.overview ?? "",
          voteAverage: tmdb.vote_average ?? null,
          genreIds: tmdb.genre_ids ?? [],
          bypassService: bypassResult.service,
          ingestedAt: new Date().toISOString(),
        },
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        mediaItem = await getMediaItemByTmdbId(tmdb.id, resolvedType);
      } else {
        throw err;
      }
    }
  }

  if (!mediaItem?.id) {
    res.status(500).json({ error: "Failed to save media item." });
    return;
  }

  const mediaId = String(mediaItem.id);

  // ── 5. Save each resolved link as a mediaSource (shared helper) ───────────
  const { saved: savedSources, skipped: skippedSources } = await saveResolvedSources({
    mediaId,
    originUrl: url,
    links: bypassResolution.resolved.map(({ link }) => link),
    resolved: bypassResolution.resolved,
    failedLinks: bypassResolution.failed,
    fileName: bypassResult.fileName ?? null,
    fileSizeHint: bypassResult.fileSize ?? null,
    qualityHint: hintQuality ?? null,
    language,
    isSeries: resolvedType === "tv",
  });

  // ── 6. Background torrent discovery (fire-and-forget) ───────────────────
  // After saving DDL sources, asynchronously find magnet links from YTS/Torrentio.
  // We need the IMDB ID — fetch it from TMDB if not available.
  void (async () => {
    try {
      const { discoverTorrents } = await import("../lib/torrentDiscovery");
      const { createMediaSource: cms, findMediaSourceByReference: fmsr } = await import("@workspace/db/mongo");
      const { isCamOrTheaterPrint } = await import("../lib/sourceMetadata");

      // Fetch IMDB ID from TMDB
      let imdbId: string | null = null;
      try {
        const tRes = await fetch(
          `https://api.themoviedb.org/3/${resolvedType === "tv" ? "tv" : "movie"}/${tmdb.id}?api_key=${TMDB_KEY}&language=en-US`,
          { signal: AbortSignal.timeout(8_000) },
        );
        if (tRes.ok) {
          const tData = await tRes.json() as { imdb_id?: string };
          imdbId = tData.imdb_id ?? null;
        }
      } catch { /* ignore */ }

      if (!imdbId) return;

      const torrents = await discoverTorrents(imdbId, title, releaseYear);
      let added = 0;
      for (const torrent of torrents) {
        if (isCamOrTheaterPrint(torrent.title, torrent.quality, torrent.releaseType)) continue;
        if (await fmsr("torrent", torrent.magnetUri)) continue;
        await cms({
          mediaId,
          provider: "torrent",
          sourceType: "webtorrent",
          sourceReference: torrent.magnetUri,
          originUrl: torrent.source === "yts" ? `https://yts.mx/movie/${imdbId}` : null,
          label: `${torrent.quality ?? ""} ${torrent.releaseType ?? ""}`.trim() || torrent.source,
          quality: torrent.quality,
          resolution: torrent.quality,
          language: null,
          container: "mkv",
          mimeType: "video/x-matroska",
          fileSize: torrent.sizeBytes ?? null,
          duration: null,
          isActive: true,
          isAvailable: true,
          status: "available",
          supportsRange: false,
          supportsStreaming: true,
          expiresAt: null,
          audioLanguages: [],
          subtitleLanguages: [],
          format: null,
        });
        added++;
      }
      if (added > 0) {
        logger.info({ mediaId, imdbId, added }, "[ingest] torrent sources added in background");
      }
    } catch (err) {
      logger.debug({ err: (err as Error).message }, "[ingest] background torrent discovery failed (non-critical)");
    }
  })();

  // ── 7. Respond ────────────────────────────────────────────────────────────
  res.status(201).json({
    media: {
      id: mediaId,
      tmdbId: mediaItem.tmdbId ?? null,
      mediaType: mediaItem.mediaType,
      title: mediaItem.title,
      releaseYear: mediaItem.releaseYear ?? null,
      posterPath,
    },
    bypass: {
      service: bypassResult.service,
      executionTime: bypassResult.executionTime,
      resolvedLinks: bypassResult.links.length,
    },
    sources: {
      saved: savedSources,
      skipped: skippedSources,
    },
  });
});

export default router;
