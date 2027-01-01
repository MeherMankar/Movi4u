/**
 * On-demand fetch — find and ingest sources for a title not in the catalog.
 *
 * GET /api/on-demand
 *   - If already in catalog with active resolved sources → { status: "found" } immediately
 *   - Otherwise creates a MongoDB job, fires background work, returns { status: "searching", jobId }
 *   - Background work survives Heroku's 30s request timeout
 *
 * GET /api/on-demand/status?jobId=<id>
 *   - Returns { status: "searching" | "found" | "not_found" | "error", ... }
 *   - Stored in MongoDB so any dyno can serve the poll
 *
 * Query params for /api/on-demand:
 *   tmdbId   — TMDB ID (required)
 *   type     — "movie" | "tv" (required)
 *   title    — movie/series title for site search (required)
 *   year     — release year (optional)
 */

import { Router, type IRouter } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { FzBypassedResult } from "../lib/fzbypassClient";
import { searchInlineFirst } from "../lib/sourceSearch";
import { bypassUrl, isBypassResolverUrl, type BypassLink } from "../lib/bypassClient";
import { resolveBypassLinks } from "../lib/bypassResolution";
import {
  getMediaItemByTmdbId,
  upsertMediaItem,
  createMediaSource,
  findMediaSourceByReference,
  updateMediaSource,
  getMediaSourcesByMediaId,
  isDuplicateKeyError,
  createOnDemandJob,
  getOnDemandJob,
  updateOnDemandJob,
} from "@workspace/db/mongo";
import {
  DirectMediaAdapter,
  assertPublicDestination,
  requiresProviderPageResolution,
} from "../lib/sourceAdapters";
import { resolveSourceFileSize } from "../lib/mediaSourceRefresh";
import { logger } from "../lib/logger";
import {
  extractVideoQuality,
  extractVideoContainer,
  extractLanguage,
  extractLanguages,
  isCamOrTheaterPrint,
} from "../lib/sourceMetadata";

const router: IRouter = Router();

function isStreamable(url: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase();
    if (h.includes("googleusercontent.com")) return false;
    if (h === "t.me" || h === "telegram.me" || h === "telegram.dog") return false;
    if (h.includes("gofile.io") && url.includes("/d/")) return false;
    if (h.includes("pixeldrain") && url.includes("/u/")) return false;
    return true;
  } catch { return false; }
}

function extractReleaseSource(...values: Array<string | undefined>): string | null {
  const sources = ["webrip", "web-dl", "bluray", "hdtv", "dvdrip", "bdrip", "hdrip", "web"];
  for (const v of values) {
    if (!v) continue;
    const lower = v.toLowerCase();
    for (const src of sources) {
      if (lower.includes(src)) return src;
    }
  }
  return null;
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

// ── Background work (runs after response is sent) ─────────────────────────────
async function runOnDemandJob(
  jobId: string,
  tmdbId: number,
  type: "movie" | "tv",
  title: string,
  year: string | undefined,
): Promise<void> {
  const adapter = new DirectMediaAdapter();

  try {
    logger.info({ tmdbId, type, title, year }, "[on-demand] starting FZBypass search");

    let fzResults: FzBypassedResult[] = [];
    try {
      fzResults = (await searchInlineFirst(title, year)).pages;
      logger.info({ tmdbId, resultCount: fzResults.length }, "[on-demand] search complete");
    } catch (err) {
      logger.warn({ err: (err as Error).message }, "[on-demand] search failed");
    }

    // Build bypass link roots from search results
    const roots: BypassLink[] = [];
    for (const result of fzResults) {
      if (!result.ok) {
        if (!result.page_url || !adapter.canResolve(result.page_url)) {
          logger.warn({ site: result.site, error: result.error }, "[on-demand] site failed");
          continue;
        }
        roots.push({
          url: result.page_url,
          name: result.title,
          sourcePageUrl: result.page_url,
          sourceSite: result.site,
        } as unknown as BypassLink);
        continue;
      }
      logger.info({ site: result.site, links: result.links.length }, "[on-demand] site ok");

      const labelMap = new Map<string, string>();
      if (result.link_labels) {
        for (const ll of result.link_labels) {
          labelMap.set(ll.url, ll.label ?? "");
        }
      }

      for (const candidateUrl of result.links) {
        if (!adapter.canResolve(candidateUrl)) continue;
        const rawLabel = labelMap.get(candidateUrl) ?? "";
        roots.push({
          url: candidateUrl,
          name: rawLabel || result.title,
          fileName: extractVideoContainer(rawLabel) ? rawLabel : undefined,
          size: undefined,
          quality: extractVideoQuality(rawLabel, result.title) ?? undefined,
          sourcePageUrl: result.page_url,
          sourceSite: result.site,
        } as unknown as BypassLink);
      }

      if (result.page_url && adapter.canResolve(result.page_url)) {
        roots.push({
          url: result.page_url,
          name: result.title,
          sourcePageUrl: result.page_url,
          sourceSite: result.site,
        } as unknown as BypassLink);
      }
    }

    logger.info({ tmdbId, rootCount: roots.length }, "[on-demand] resolving bypass links");

    // Recursively resolve all intermediate DDL links → final CDN URLs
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
      const filename = link.fileName || undefined;
      return {
        url: link.url,
        sourceReference: link.url,
        originUrl: link.resolverPageUrl || link.sourcePageUrl || "",
        site: link.sourceSite || "",
        label: link.name || "",
        quality: extractVideoQuality(link.quality, filename, link.name) ?? undefined,
        language: extractLanguage(filename, link.name) ?? undefined,
        languages: extractLanguages(filename, link.name),
        fileSize: resolveSourceFileSize(
          link.size,
          filename ?? link.name,
          validation.source.metadata.fileSize,
        ) ?? undefined,
        originalFilename: filename,
        container: extractVideoContainer(filename, link.name) ?? undefined,
        mimeType: validation.source.mimeType ?? null,
        status: validation.status,
        supportsRange: validation.source.supportsRange,
      };
    });

    logger.info({ tmdbId, resolved: allLinks.length, failed: bypassResolution.failed.length }, "[on-demand] resolution done");

    if (!allLinks.length) {
      await updateOnDemandJob(jobId, { status: "not_found", message: "No playable sources found." });
      return;
    }

    // Upsert mediaItem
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

    if (!mediaItem?.id) throw new Error("Failed to save media item.");
    const mediaId = String(mediaItem.id);

    // Keep each validated direct URL distinct and retain its provider page for refreshes.
    let savedCount = 0;
    for (const link of allLinks) {
      if (isCamOrTheaterPrint(
        link.url,
        link.originalFilename,
        link.label,
        link.quality,
        title,
      )) continue;
      let sourceReference = link.sourceReference;
      let existingSource = await findMediaSourceByReference("direct", sourceReference);
      if (existingSource && String(existingSource.mediaId) !== mediaId) {
        if (!link.originUrl || link.originUrl === sourceReference) {
          logger.warn({ tmdbId, site: link.site }, "[on-demand] source reference belongs to another media item");
          continue;
        }
        sourceReference = link.originUrl;
        existingSource = await findMediaSourceByReference("direct", sourceReference);
        if (existingSource && String(existingSource.mediaId) !== mediaId) {
          logger.warn({ tmdbId, site: link.site }, "[on-demand] provider reference belongs to another media item");
          continue;
        }
      }
      if (existingSource) {
        const updatedSource = await updateMediaSource(String(existingSource.id), {
          isActive: true,
          isAvailable: true,
          isResolvedDdl: true,
          status: link.status,
          supportsStreaming: true,
          supportsRange: link.supportsRange,
          expiresAt: null,
        });
        if (updatedSource) {
          savedCount++;
          continue;
        }
      }
      try {
        await createMediaSource({
          mediaId, provider: "direct", sourceType: "direct_https", sourceReference,
          originUrl: link.originUrl, label: link.label || null, quality: link.quality ?? null,
          language: link.language ?? null, container: link.container ?? null,
          mimeType: link.mimeType ?? null,
          fileSize: link.fileSize ?? null, duration: null, originalFilename: link.originalFilename ?? null,
          isActive: true, isAvailable: true, status: link.status, supportsStreaming: true,
          supportsRange: link.supportsRange, streamable: isStreamable(sourceReference),
          isResolvedDdl: true, expiresAt: null,
          audioLanguages: link.languages?.length ? link.languages : link.language ? [link.language] : [], subtitleLanguages: [],
          format: null, resolution: link.quality ?? null,
        });
        savedCount++;
      } catch (err) {
        if (!isDuplicateKeyError(err)) logger.warn({ err: (err as Error).message }, "[on-demand] source save failed");
      }
    }

    logger.info({ tmdbId, savedCount }, "[on-demand] done");

    // Background torrent discovery — fire and forget after saving DDL sources
    if (savedCount > 0) {
      void (async () => {
        try {
          const { discoverTorrents } = await import("../lib/torrentDiscovery");
          const { createMediaSource: cms, findMediaSourceByReference: fmsr } = await import("@workspace/db/mongo");
          const { isCamOrTheaterPrint } = await import("../lib/sourceMetadata");
          const tRes = await fetch(
            `https://api.themoviedb.org/3/${type === "tv" ? "tv" : "movie"}/${tmdbId}?api_key=${process.env.TMDB_API_KEY ?? ""}&language=en-US`,
            { signal: AbortSignal.timeout(8_000) },
          );
          if (!tRes.ok) return;
          const tData = await tRes.json() as { imdb_id?: string };
          const imdbId = tData.imdb_id;
          if (!imdbId) return;
          const title = String(mediaItem.title ?? "");
          const releaseYear = Number(mediaItem.releaseYear) || undefined;
          const torrents = await discoverTorrents(imdbId, title, releaseYear);
          let added = 0;
          for (const torrent of torrents) {
            if (isCamOrTheaterPrint(torrent.title)) continue;
            if (await fmsr("torrent", torrent.magnetUri)) continue;
            await cms({
              mediaId,
              provider: "torrent", sourceType: "webtorrent",
              sourceReference: torrent.magnetUri,
              originUrl: torrent.source === "yts" ? `https://yts.mx/movie/${imdbId}` : null,
              label: `${torrent.quality ?? ""} ${torrent.releaseType ?? ""}`.trim() || torrent.source,
              quality: torrent.quality, resolution: torrent.quality, language: null,
              container: "mkv", mimeType: "video/x-matroska", fileSize: torrent.sizeBytes ?? null,
              duration: null, isActive: true, isAvailable: true, status: "available",
              supportsRange: false, supportsStreaming: true, expiresAt: null,
              audioLanguages: [], subtitleLanguages: [], format: null,
            });
            added++;
          }
          if (added > 0) logger.info({ mediaId, imdbId, added }, "[on-demand] torrent sources added");
        } catch { /* non-critical */ }
      })();
    }

    await updateOnDemandJob(jobId, {
      status: savedCount > 0 ? "found" : "not_found",
      media: { id: mediaId, tmdbId: mediaItem.tmdbId ?? tmdbId, mediaType: mediaItem.mediaType, title: mediaItem.title, posterPath: mediaItem.posterPath ?? null },
      sourceCount: savedCount,
    });
  } catch (err) {
    logger.error({ err: (err as Error).message, tmdbId }, "[on-demand] job failed");
    await updateOnDemandJob(jobId, { status: "error", error: (err as Error).message }).catch(() => {});
  }
}

// ── Routes ────────────────────────────────────────────────────────────────────

router.get("/on-demand", async (req, res) => {
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid query parameters.", details: parsed.error.flatten() });
    return;
  }

  const { tmdbId, type, title, year } = parsed.data;

  // Already in catalog with fully resolved active sources → return immediately
  const existing = await getMediaItemByTmdbId(tmdbId, type);
  if (existing) {
    const sources = await getMediaSourcesByMediaId(String(existing.id));
    const active = sources.filter(s =>
      s.isActive !== false && s.isAvailable !== false && s.isResolvedDdl === true &&
      (!isBypassResolverUrl(String(s.sourceReference || "")) ||
        requiresProviderPageResolution(String(s.sourceReference || ""))) &&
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

  // Create MongoDB job and fire background work (doesn't block response)
  const jobId = randomUUID();
  const claimed = await createOnDemandJob({ jobId, tmdbId, mediaType: type, title, year });
  const claimedJobId = String((claimed.job as { jobId?: string } | undefined)?.jobId || jobId);
  if (claimed.created) {
    // Fire and forget — only the process that claimed the job starts work.
    void runOnDemandJob(claimedJobId, tmdbId, type, title, year);
  }

  res.json({ status: "searching", jobId: claimedJobId });
});

router.get("/on-demand/status", async (req, res) => {
  const jobId = typeof req.query.jobId === "string" ? req.query.jobId : "";
  if (!jobId) { res.status(400).json({ error: "jobId is required." }); return; }

  const job = await getOnDemandJob(jobId);
  if (!job) { res.status(404).json({ error: "Job not found or expired." }); return; }

  res.json(job);
});

export default router;
