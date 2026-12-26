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
import { bypassUrl, isBypassResolverUrl, type BypassLink } from "../lib/bypassClient";
import { resolveBypassLinks } from "../lib/bypassResolution";
import {
  getMediaItemByTmdbId,
  upsertMediaItem,
  createMediaSource,
  findMediaSourceByReference,
  getMediaSourcesByMediaId,
  updateMediaSource,
  isDuplicateKeyError,
} from "@workspace/db/mongo";
import { assertPublicDestination, DirectMediaAdapter } from "../lib/sourceAdapters";
import {
  extractLanguage,
  extractReleaseSource,
  extractReportedFileSize,
  extractVideoContainer,
  extractVideoQuality,
} from "../lib/sourceMetadata";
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
    const hasUnverifiedResolverPages = active.some((source) =>
      source.provider === "direct" &&
      source.isResolvedDdl !== true &&
      typeof source.sourceReference === "string" &&
      isBypassResolverUrl(source.sourceReference)
    );
    if (active.length > 0 && !hasUnverifiedResolverPages) {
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

  // 4. Resolve all site and mirror URLs to validated direct-media links.
  const adapter = new DirectMediaAdapter();
  const roots: BypassLink[] = [];

  for (const result of fzResults) {
    if (!result.ok) {
      logger.warn({ site: result.site, error: result.error }, "[on-demand] site bypass failed");
    } else {
      logger.info({ site: result.site, linkCount: result.links.length }, "[on-demand] site bypass ok");
    }

    // Build url→label map from the structured link_labels field
    const labelMap = new Map<string, string>();
    if (result.link_labels) {
      for (const ll of result.link_labels) labelMap.set(ll.url, ll.label ?? "");
    }

    for (const candidateUrl of result.ok ? result.links : []) {
      if (!adapter.canResolve(candidateUrl)) continue;
      const rawLabel = labelMap.get(candidateUrl) ?? "";
      const size = rawLabel.match(/\b\d+(?:\.\d+)?\s*(?:bytes?|b|kib|kb|mib|mb|gib|gb|tib|tb)\b/i)?.[0];
      roots.push({
        url: candidateUrl,
        name: rawLabel || result.title,
        fileName: extractVideoContainer(rawLabel) ? rawLabel : undefined,
        size,
        quality: extractVideoQuality(rawLabel, result.title) ?? undefined,
        sourcePageUrl: result.page_url,
        sourceSite: result.site,
        releaseSource: extractReleaseSource(rawLabel, result.title) ?? undefined,
      });
    }

    if (result.page_url && adapter.canResolve(result.page_url)) {
      roots.push({
        url: result.page_url,
        name: result.title,
        quality: extractVideoQuality(result.title) ?? undefined,
        sourcePageUrl: result.page_url,
        sourceSite: result.site,
        releaseSource: extractReleaseSource(result.title) ?? undefined,
      });
    }
  }

  const bypassResolution = await resolveBypassLinks(roots, {
    bypass: (url) => bypassUrl(url),
    ensurePublic: (url) => assertPublicDestination(url),
    resolveDirect: async (url, quality) => {
      const source = await adapter.resolve(url, quality);
      return adapter.validate(source);
    },
    maxDepth: 5,
    maxUrls: 120,
  });
  const allLinks = bypassResolution.resolved.map(({ link, validation }) => {
    const filename = link.fileName ||
      (link.name && extractVideoContainer(link.name) ? link.name : undefined);
    const reportedSize = extractReportedFileSize(link.size, link.name, filename);
    const validatedSize = Number(validation.source.metadata.fileSize);
    return {
      url: link.url,
      pageUrl: link.sourcePageUrl || "",
      site: link.sourceSite || "",
      label: link.name || "",
      quality: extractVideoQuality(link.quality, filename, link.name) ?? undefined,
      language: extractLanguage(filename, link.name) ?? undefined,
      fileSize: reportedSize ??
        (Number.isSafeInteger(validatedSize) && validatedSize > 0 ? validatedSize : undefined),
      originalFilename: filename,
      container: extractVideoContainer(filename, link.name) ?? undefined,
      releaseSource: link.releaseSource ||
        extractReleaseSource(filename, link.name) || undefined,
    };
  });

  logger.info({
    tmdbId,
    resolvedLinks: allLinks.length,
    failedLinks: bypassResolution.failed.length,
  }, "[on-demand] nested bypass resolution complete");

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
    const existingSource = await findMediaSourceByReference("direct", link.url);
    if (existingSource) {
      if (String(existingSource.mediaId) === mediaId && existingSource.isResolvedDdl !== true) {
        await updateMediaSource(String(existingSource.id), {
          isResolvedDdl: true,
          originUrl: link.pageUrl || existingSource.originUrl,
          label: [link.releaseSource, link.site].filter(Boolean).join(" - ") || link.label || null,
          quality: link.quality ?? existingSource.quality ?? null,
          resolution: link.quality ?? existingSource.resolution ?? null,
          language: link.language ?? existingSource.language ?? null,
          fileSize: link.fileSize ?? existingSource.fileSize ?? null,
          originalFilename: link.originalFilename ?? existingSource.originalFilename ?? null,
          container: link.container ?? existingSource.container ?? null,
          format: link.releaseSource ?? existingSource.format ?? null,
        });
      }
      savedCount++;
      continue;
    }
    try {
      await createMediaSource({
        mediaId, provider: "direct", sourceType: "direct_https", sourceReference: link.url,
        originUrl: link.pageUrl, isResolvedDdl: true,
        label: [link.releaseSource, link.site].filter(Boolean).join(" - ") || link.label || null,
        quality: link.quality ?? null, language: link.language ?? null,
        container: link.container ?? null, mimeType: null, fileSize: link.fileSize ?? null, duration: null,
        originalFilename: link.originalFilename ?? null,
        isActive: true, isAvailable: true, status: "available", supportsRange: false,
        streamable: isStreamable(link.url), expiresAt: null,
        audioLanguages: link.language ? [link.language] : [],
        subtitleLanguages: [], format: link.releaseSource ?? null, resolution: link.quality ?? null,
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
