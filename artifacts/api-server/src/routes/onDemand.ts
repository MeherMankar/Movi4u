/**
 * GET /api/on-demand
 *
 * Called by the frontend when a user searches for a movie/series that isn't
 * in the Movi4u catalog. Queries FZBypassBot's /search-and-bypass endpoint,
 * resolves the DDL links it returns, saves them to MongoDB, and returns the
 * saved mediaItem so the player can start immediately.
 *
 * Query params:
 *   tmdbId   — TMDB ID (required)
 *   type     — "movie" | "tv" (required)
 *   title    — movie/series title (required, used for site search)
 *   year     — release year (optional, improves search accuracy)
 *
 * Response (200):
 *   { status: "found", media: { id, tmdbId, mediaType, title, posterPath }, sourceCount: N }
 *
 * Response (202):
 *   { status: "searching" }  — FZBypass not configured, nothing to do
 *
 * Response (404):
 *   { status: "not_found", message: "No sources found" }
 */

import { Router, type IRouter } from "express";
import { z } from "zod";
import { fzSearchAndBypass, fzConfigured } from "../lib/fzbypassClient";
import { bypassUrl } from "../lib/bypassClient";
import {
  getMediaItemByTmdbId,
  upsertMediaItem,
  createMediaSource,
  findMediaSourceByReference,
  getMediaSourcesByMediaId,
  isDuplicateKeyError,
} from "@workspace/db/mongo";
import { DirectMediaAdapter } from "../lib/sourceAdapters";

const router: IRouter = Router();

const querySchema = z.object({
  tmdbId: z.string().regex(/^\d+$/).transform(Number),
  type: z.enum(["movie", "tv"]),
  title: z.string().min(1).max(200),
  year: z.string().optional(),
});

// Known non-streamable URL patterns — save as download sources only
function isStreamable(url: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase();
    if (h.includes("googleusercontent.com")) return false;
    if (h === "t.me" || h === "telegram.me" || h === "telegram.dog") return false;
    if (h.includes("gofile.io")) return false;
    if (h.includes("pixeldrain") && url.includes("/u/")) return false;
    return true;
  } catch {
    return false;
  }
}

router.get("/on-demand", async (req, res) => {
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid query parameters.", details: parsed.error.flatten() });
    return;
  }

  const { tmdbId, type, title, year } = parsed.data;

  // If FZBypass isn't configured, tell the frontend to skip silently
  if (!fzConfigured()) {
    res.status(202).json({ status: "searching", message: "On-demand fetch not configured." });
    return;
  }

  // ── 1. Check if already in catalog ──────────────────────────────────────────
  const existing = await getMediaItemByTmdbId(tmdbId, type);
  if (existing) {
    const sources = await getMediaSourcesByMediaId(String(existing.id));
    const activeSources = sources.filter(
      (s) => s.isActive !== false && s.isAvailable !== false &&
        (!s.expiresAt || new Date(String(s.expiresAt)).getTime() > Date.now()),
    );
    if (activeSources.length > 0) {
      res.json({
        status: "found",
        media: {
          id: existing.id,
          tmdbId: existing.tmdbId,
          mediaType: existing.mediaType,
          title: existing.title,
          posterPath: existing.posterPath ?? null,
        },
        sourceCount: activeSources.length,
      });
      return;
    }
  }

  // ── 2. Search FZBypassBot ────────────────────────────────────────────────────
  let fzResults;
  try {
    fzResults = await fzSearchAndBypass(title, year);
  } catch (err) {
    console.error("[on-demand] FZBypass search failed:", (err as Error).message);
    res.status(404).json({ status: "not_found", message: "Search failed." });
    return;
  }

  if (!fzResults.length) {
    res.status(404).json({ status: "not_found", message: "No results found on any site." });
    return;
  }

  // ── 3. Collect all direct links from results ─────────────────────────────────
  const adapter = new DirectMediaAdapter();
  const allLinks: Array<{ url: string; site: string; pageUrl: string; label?: string }> = [];

  for (const result of fzResults) {
    if (!result.ok) continue;
    for (const link of result.links) {
      if (adapter.canResolve(link)) {
        allLinks.push({ url: link, site: result.site, pageUrl: result.page_url });
      }
    }
  }

  // Also try bypassing the page URLs directly with the bypass API
  // (some sites return HTML result with intermediate links that need a second pass)
  const topPageUrls = fzResults.slice(0, 2).map((r) => r.page_url);
  await Promise.allSettled(topPageUrls.map(async (pageUrl) => {
    try {
      const bypassed = await bypassUrl(pageUrl);
      if (bypassed.success) {
        for (const link of bypassed.links) {
          if (adapter.canResolve(link.url) && !allLinks.some((l) => l.url === link.url)) {
            allLinks.push({ url: link.url, site: "bypass", pageUrl, label: link.name });
          }
        }
      }
    } catch { /* ignore */ }
  }));

  if (!allLinks.length) {
    res.status(404).json({ status: "not_found", message: "No playable sources resolved." });
    return;
  }

  // ── 4. Upsert mediaItem ───────────────────────────────────────────────────────
  const IMG_BASE = "https://image.tmdb.org/t/p/w500";
  let mediaItem = await getMediaItemByTmdbId(tmdbId, type);

  if (!mediaItem) {
    // Fetch TMDB metadata to fill in poster/overview
    let tmdbData: Record<string, unknown> = {};
    const TMDB_KEY = process.env.TMDB_API_KEY ?? "";
    if (TMDB_KEY) {
      try {
        const endpoint = type === "tv"
          ? `https://api.themoviedb.org/3/tv/${tmdbId}?api_key=${TMDB_KEY}&language=en-US`
          : `https://api.themoviedb.org/3/movie/${tmdbId}?api_key=${TMDB_KEY}&language=en-US`;
        const tmdbRes = await fetch(endpoint, { signal: AbortSignal.timeout(8_000) });
        if (tmdbRes.ok) tmdbData = await tmdbRes.json() as Record<string, unknown>;
      } catch { /* non-fatal */ }
    }

    const resolvedTitle = String(
      (tmdbData.title as string) ?? (tmdbData.name as string) ?? title,
    );
    const releaseYear = Number(
      String((tmdbData.release_date as string) ?? (tmdbData.first_air_date as string) ?? year ?? "").slice(0, 4),
    ) || undefined;
    const posterPath = tmdbData.poster_path
      ? `${IMG_BASE}${tmdbData.poster_path}`
      : null;

    try {
      mediaItem = await upsertMediaItem({
        tmdbId,
        mediaType: type,
        title: resolvedTitle,
        releaseYear,
        posterPath,
        metadata: {
          overview: (tmdbData.overview as string) ?? "",
          voteAverage: (tmdbData.vote_average as number) ?? null,
          genreIds: (tmdbData.genre_ids as number[]) ?? [],
          onDemandFetch: true,
          fetchedAt: new Date().toISOString(),
        },
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        mediaItem = await getMediaItemByTmdbId(tmdbId, type);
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

  // ── 5. Save sources ───────────────────────────────────────────────────────────
  let savedCount = 0;
  for (const link of allLinks) {
    const existing = await findMediaSourceByReference("direct", link.url);
    if (existing) { savedCount++; continue; }
    try {
      await createMediaSource({
        mediaId,
        provider: "direct",
        sourceType: "direct_https",
        sourceReference: link.url,
        originUrl: link.pageUrl,
        label: link.label ?? link.site ?? null,
        quality: null,
        language: null,
        container: null,
        mimeType: null,
        fileSize: null,
        duration: null,
        isActive: true,
        isAvailable: true,
        status: "available",
        supportsRange: false,
        streamable: isStreamable(link.url),
        expiresAt: null,
        audioLanguages: [],
        subtitleLanguages: [],
        format: null,
        resolution: null,
      });
      savedCount++;
    } catch (err) {
      if (!isDuplicateKeyError(err)) console.warn("[on-demand] source save failed:", (err as Error).message);
    }
  }

  res.json({
    status: "found",
    media: {
      id: mediaId,
      tmdbId: mediaItem.tmdbId ?? tmdbId,
      mediaType: mediaItem.mediaType,
      title: mediaItem.title,
      posterPath: mediaItem.posterPath ?? null,
    },
    sourceCount: savedCount,
  });
});

export default router;
