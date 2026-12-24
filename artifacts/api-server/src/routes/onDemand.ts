/**
 * On-demand fetch — find and ingest sources for a title not in the catalog.
 *
 * GET /api/on-demand
 *   Checks catalog first. If already there with active sources → { status: "found" }.
 *   Otherwise calls FZBypassBot synchronously (up to 90s) and returns the result.
 *   No job/poll pattern needed — single request, single response.
 *
 * Query params:
 *   tmdbId   — TMDB ID (required)
 *   type     — "movie" | "tv" (required)
 *   title    — movie/series title for site search (required)
 *   year     — release year (optional)
 *
 * Responses:
 *   200 { status: "found",     media, sourceCount }
 *   200 { status: "not_found", message }
 *   202 { status: "not_configured" }   — FZBypass env vars not set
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
import { extractVideoQuality, extractLanguage } from "../lib/sourceMetadata";
import { logger } from "../lib/logger";

const router: IRouter = Router();

function isStreamable(url: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase();
    if (h === "t.me" || h === "telegram.me" || h === "telegram.dog") return false;
    if (h.includes("gofile.io") && url.includes("/d/")) return false;
    if (h.includes("pixeldrain") && url.includes("/u/")) return false;
    return true;
  } catch { return false; }
}

const IMG_BASE = "https://image.tmdb.org/t/p/w500";

async function fetchTmdbMeta(tmdbId: number, type: "movie" | "tv"): Promise<Record<string, unknown>> {
  const key = process.env.TMDB_API_KEY ?? "";
  if (!key) return {};
  try {
    const url = type === "tv"
      ? `https://api.themoviedb.org/3/tv/${tmdbId}?api_key=${key}&language=en-US`
      : `https://api.themoviedb.org/3/movie/${tmdbId}?api_key=${key}&language=en-US`;
    const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    return res.ok ? await res.json() as Record<string, unknown> : {};
  } catch { return {}; }
}

const querySchema = z.object({
  tmdbId: z.string().regex(/^\d+$/).transform(Number),
  type: z.enum(["movie", "tv"]),
  title: z.string().min(1).max(200),
  year: z.string().optional(),
});

router.get("/on-demand", async (req, res) => {
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid query parameters.", details: parsed.error.flatten() });
    return;
  }

  const { tmdbId, type, title, year } = parsed.data;

  // 1. Already in catalog with active sources → return immediately
  const existing = await getMediaItemByTmdbId(tmdbId, type);
  if (existing) {
    const sources = await getMediaSourcesByMediaId(String(existing.id));
    const active = sources.filter(s =>
      s.isActive !== false && s.isAvailable !== false &&
      (!s.expiresAt || new Date(String(s.expiresAt)).getTime() > Date.now())
    );
    if (active.length > 0) {
      res.json({
        status: "found",
        media: { id: existing.id, tmdbId: existing.tmdbId, mediaType: existing.mediaType, title: existing.title, posterPath: existing.posterPath ?? null },
        sourceCount: active.length,
      });
      return;
    }
  }

  // 2. FZBypass not configured
  if (!fzConfigured()) {
    res.status(202).json({ status: "not_configured" });
    return;
  }

  // 3. Call FZBypassBot — synchronous, single response
  // Try with year first; if that yields nothing, retry without year (broader match).
  logger.info({ tmdbId, type, title, year }, "[on-demand] starting FZBypass search");

  let fzResults: Awaited<ReturnType<typeof fzSearchAndBypass>> = [];
  try {
    fzResults = await fzSearchAndBypass(title, year);
    logger.info({ tmdbId, resultCount: fzResults.length }, "[on-demand] FZBypass search complete");

    // No results with year — retry without it to broaden the match
    if (fzResults.length === 0 && year) {
      logger.info({ tmdbId, title }, "[on-demand] no results with year, retrying without");
      fzResults = await fzSearchAndBypass(title);
      logger.info({ tmdbId, resultCount: fzResults.length }, "[on-demand] FZBypass retry (no year) complete");
    }
  } catch (err) {
    logger.warn({ err: (err as Error).message, tmdbId }, "[on-demand] FZBypass search failed");
  }

  // 4. Collect valid direct links
  const adapter = new DirectMediaAdapter();
  const allLinks: Array<{ url: string; site: string; pageUrl: string; label?: string; quality?: string; language?: string }> = [];

  for (const result of fzResults) {
    if (!result.ok) {
      logger.warn({ site: result.site, error: result.error }, "[on-demand] site bypass failed");
      // Still store the page URL — VexoraBypassBot /bypass will resolve it at playback time
    } else {
      logger.info({ site: result.site, linkCount: result.links.length }, "[on-demand] site bypass ok");
    }

    // Build url→label map from the structured link_labels field
    const labelMap = new Map<string, string>();
    if (result.link_labels) {
      for (const ll of result.link_labels) labelMap.set(ll.url, ll.label ?? "");
    }

    // Collect intermediate hub links from successful bypasses
    for (const link of result.links) {
      if (adapter.canResolve(link) && !allLinks.some(l => l.url === link)) {
        const rawLabel = labelMap.get(link) ?? "";
        const quality = extractVideoQuality(rawLabel) ?? extractVideoQuality(result.title) ?? undefined;
        const language = extractLanguage(rawLabel, result.title) ?? undefined;
        allLinks.push({ url: link, site: result.site, pageUrl: result.page_url, label: rawLabel || result.title || undefined, quality, language });
      }
    }

    // Always store the page URL itself as a provider-page source (resolved at playback)
    if (result.page_url && adapter.canResolve(result.page_url) && !allLinks.some(l => l.url === result.page_url)) {
      allLinks.push({
        url: result.page_url,
        site: result.site,
        pageUrl: result.page_url,
        label: result.site,
        quality: extractVideoQuality(result.title) ?? undefined,
        language: extractLanguage(result.title) ?? undefined,
      });
    }
  }

  // 5. Second-pass bypass on page URLs via betafiles API
  const topPages = fzResults.slice(0, 2).map(r => r.page_url);
  await Promise.allSettled(topPages.map(async (pageUrl) => {
    try {
      const bypassed = await bypassUrl(pageUrl);
      if (bypassed.success) {
        for (const link of bypassed.links) {
          if (adapter.canResolve(link.url) && !allLinks.some(l => l.url === link.url)) {
            allLinks.push({ url: link.url, site: "bypass", pageUrl, label: link.name });
          }
        }
      }
    } catch { /* ignore */ }
  }));

  logger.info({ tmdbId, totalLinks: allLinks.length }, "[on-demand] total links after bypass");

  if (!allLinks.length) {
    res.json({ status: "not_found", message: "No playable sources found." });
    return;
  }

  // 6. Upsert mediaItem
  let mediaItem = await getMediaItemByTmdbId(tmdbId, type);
  if (!mediaItem) {
    const tmdbData = await fetchTmdbMeta(tmdbId, type);
    const resolvedTitle = String((tmdbData.title as string) ?? (tmdbData.name as string) ?? title);
    const releaseYear = Number(String((tmdbData.release_date as string) ?? (tmdbData.first_air_date as string) ?? year ?? "").slice(0, 4)) || undefined;
    const posterPath = tmdbData.poster_path ? `${IMG_BASE}${tmdbData.poster_path}` : null;
    try {
      mediaItem = await upsertMediaItem({
        tmdbId, mediaType: type, title: resolvedTitle, releaseYear, posterPath,
        metadata: { overview: (tmdbData.overview as string) ?? "", voteAverage: (tmdbData.vote_average as number) ?? null, genreIds: (tmdbData.genre_ids as number[]) ?? [], onDemandFetch: true, fetchedAt: new Date().toISOString() },
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) mediaItem = await getMediaItemByTmdbId(tmdbId, type);
      else throw err;
    }
  }

  if (!mediaItem?.id) { res.status(500).json({ error: "Failed to save media item." }); return; }
  const mediaId = String(mediaItem.id);

  // 7. Save sources
  let savedCount = 0;
  for (const link of allLinks) {
    if (await findMediaSourceByReference("direct", link.url)) { savedCount++; continue; }
    try {
      await createMediaSource({
        mediaId, provider: "direct", sourceType: "direct_https", sourceReference: link.url,
        originUrl: link.pageUrl, label: link.label ?? link.site ?? null,
        quality: link.quality ?? null, language: link.language ?? null,
        container: null, mimeType: null, fileSize: null, duration: null,
        isActive: true, isAvailable: true, status: "available", supportsRange: false,
        streamable: isStreamable(link.url), expiresAt: null,
        audioLanguages: link.language ? [link.language] : [],
        subtitleLanguages: [], format: null, resolution: link.quality ?? null,
      });
      savedCount++;
    } catch (err) {
      if (!isDuplicateKeyError(err)) logger.warn({ err: (err as Error).message }, "[on-demand] source save failed");
    }
  }

  logger.info({ tmdbId, savedCount }, "[on-demand] done");

  res.json({
    status: savedCount > 0 ? "found" : "not_found",
    media: { id: mediaId, tmdbId: mediaItem.tmdbId ?? tmdbId, mediaType: mediaItem.mediaType, title: mediaItem.title, posterPath: mediaItem.posterPath ?? null },
    sourceCount: savedCount,
    ...(savedCount === 0 && { message: "Sources were found but could not be saved." }),
  });
});

// Keep the status endpoint for backward compatibility — always returns not_found
// since jobs are now synchronous and don't use in-memory store
router.get("/on-demand/status", (_req, res) => {
  res.status(404).json({ error: "On-demand jobs are now synchronous. No status polling needed." });
});

export default router;
