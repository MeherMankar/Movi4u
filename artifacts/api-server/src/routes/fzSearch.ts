/**
 * Local-first title search with an FZBypass fallback.
 *
 * GET /api/fzsearch?query=<title>&year=<year>&type=movie|tv
 *
 * Searches built-in scrapers first, then merges candidates from the configured
 * FZBypassBot /search API before resolving and indexing usable sources.
 * The frontend polls /api/indexed-media and /api/fzsearch/status until the
 * background job completes or the UI's bounded wait expires.
 *
 * Responses:
 *   200 { status: "searching" }         — job started, poll indexed-media
 *   200 { status: "done" }              — job already completed
 *
 * GET /api/fzsearch/status?query=<title>&year=<year>&type=movie|tv
 *   200 { status: "searching" | "done" | "error" | "unknown" }
 */

import { Router, type IRouter } from "express";
import { z } from "zod";
import type { FzBypassedResult } from "../lib/fzbypassClient";
import { searchInlineFirst } from "../lib/sourceSearch";
import { bypassUrl, type BypassLink } from "../lib/bypassClient";
import { resolveBypassLinks } from "../lib/bypassResolution";
import {
  upsertMediaItem,
  createMediaSource,
  findMediaSourceByReference,
  updateMediaSource,
  getMediaItemByTmdbId,
  deleteMediaItem,
  isDuplicateKeyError,
} from "@workspace/db/mongo";
import { assertPublicDestination, DirectMediaAdapter } from "../lib/sourceAdapters";
import {
  extractLanguage,
  extractLanguages,
  extractReportedFileSize,
  extractReleaseSource,
  extractVideoContainer,
  extractVideoQuality,
  isCamOrTheaterPrint,
} from "../lib/sourceMetadata";
import { logger } from "../lib/logger";

const router: IRouter = Router();
const IMG_BASE = "https://image.tmdb.org/t/p/w500";

// ── In-memory job dedup ───────────────────────────────────────────────────────
const activeJobs = new Map<string, number>(); // key → started timestamp
const completedJobs = new Map<string, { status: "done" | "error"; completedAt: number }>();
const JOB_STATUS_TTL_MS = 5 * 60 * 1000;

function jobKey(query: string, year: string, type: string) {
  return `${query.toLowerCase()}|${year}|${type}`;
}

function isJobActive(key: string): boolean {
  const ts = activeJobs.get(key);
  if (!ts) return false;
  if (Date.now() - ts > JOB_STATUS_TTL_MS) {
    activeJobs.delete(key);
    return false;
  }
  return true;
}

function completedJobStatus(key: string): "done" | "error" | undefined {
  const completed = completedJobs.get(key);
  if (!completed) return undefined;
  if (Date.now() - completed.completedAt > JOB_STATUS_TTL_MS) {
    completedJobs.delete(key);
    return undefined;
  }
  return completed.status;
}

function recordCompletedJob(key: string, status: "done" | "error") {
  completedJobs.set(key, { status, completedAt: Date.now() });
  while (completedJobs.size > 500) {
    const oldestKey = completedJobs.keys().next().value;
    if (oldestKey === undefined) break;
    completedJobs.delete(oldestKey);
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function isStreamable(url: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase();
    if (h === "t.me" || h === "telegram.me" || h === "telegram.dog") return false;
    if (h.includes("gofile.io") && url.includes("/d/")) return false;
    if (h.includes("pixeldrain") && url.includes("/u/")) return false;
    return true;
  } catch { return false; }
}

interface TmdbMeta {
  tmdbId: number;
  resolvedTitle: string;
  releaseYear?: number;
  posterPath: string | null;
  overview: string;
}

async function fetchTmdbMatch(title: string, year: string, mediaType: "movie" | "tv"): Promise<TmdbMeta | null> {
  const key = process.env.TMDB_API_KEY ?? "";
  if (!key) return null;

  // Strip year from title if it's embedded (e.g. "avengers doomsday 2026" → "avengers doomsday")
  const cleanedTitle = title.replace(/\b(19|20)\d{2}\b/g, "").replace(/\s+/g, " ").trim();

  async function search(queryTitle: string, queryYear: string): Promise<TmdbMeta | null> {
    try {
      const params = new URLSearchParams({ api_key: key, query: queryTitle, language: "en-US", page: "1", include_adult: "false" });
      if (queryYear) params.set("year", queryYear);
      const res = await fetch(`https://api.themoviedb.org/3/search/${mediaType}?${params}`, { signal: AbortSignal.timeout(8_000) });
      if (!res.ok) return null;
      const data = await res.json() as { results?: Array<Record<string, unknown>> };
      if (!data.results?.length) return null;

      // When a year hint is available, prefer the result whose release year matches
      // exactly or is closest — avoids picking a 1998 film when searching for 2012.
      let best = data.results[0];
      const targetYear = Number(queryYear || year);
      if (Number.isFinite(targetYear) && targetYear > 1900) {
        let bestDist = Infinity;
        for (const hit of data.results.slice(0, 5)) {
          const rawDate = String((hit.release_date ?? hit.first_air_date) ?? "");
          const hitYear = rawDate ? Number(rawDate.slice(0, 4)) : NaN;
          const dist = Number.isFinite(hitYear) ? Math.abs(hitYear - targetYear) : 999;
          if (dist < bestDist) { bestDist = dist; best = hit; }
          if (dist === 0) break;
        }
      }

      if (!best || !Number.isSafeInteger(best.id as number)) return null;
      const rawDate = String((best.release_date ?? best.first_air_date) ?? "");
      return {
        tmdbId: best.id as number,
        resolvedTitle: String((best.title ?? best.name) ?? queryTitle),
        releaseYear: rawDate ? Number(rawDate.slice(0, 4)) || undefined : undefined,
        posterPath: best.poster_path ? `${IMG_BASE}${best.poster_path}` : null,
        overview: String(best.overview ?? ""),
      };
    } catch { return null; }
  }

  // 1. Try cleaned title with year
  const result = await search(cleanedTitle, year);
  if (result) return result;

  // 2. If year-filtered search fails, try without year (TMDB year is strict exact match)
  if (year) {
    const noYearResult = await search(cleanedTitle, "");
    if (noYearResult) return noYearResult;
  }

  // 3. Try original title without year as last resort
  if (cleanedTitle !== title) {
    return search(title.replace(/\b(19|20)\d{2}\b/g, "").replace(/\s+/g, " ").trim(), "");
  }

  return null;
}

interface LinkEntry {
  url: string;
  label: string;
  quality?: string;
  language?: string;
  languages?: string[];
  fileSize?: number;
  originalFilename?: string;
  container?: string;
  releaseSource?: string;
  originUrl?: string;
  mimeType?: string;
}

interface Group {
  cleanTitle: string;
  siteTitle: string;
  siteYear: string;
  site: string;
  pageUrl: string;
  links: LinkEntry[];
}

// ── Background search job ─────────────────────────────────────────────────────

async function runSearchJob(
  query: string,
  year: string,
  type: "movie" | "tv",
  jobKey_: string,
  startedAt: number,
): Promise<void> {
  const adapter = new DirectMediaAdapter();
  let jobStatus: "done" | "error" = "done";

  try {
    // Prefer built-in site scrapers; use the external search API only as fallback.
    let fzResults: FzBypassedResult[] = [];
    try {
      fzResults = (await searchInlineFirst(query, year)).pages;

      logger.info({ query, resultCount: fzResults.length }, "[fzsearch] search complete");
    } catch (err) {
      logger.warn({ err: (err as Error).message }, "[fzsearch] search failed");
      jobStatus = "error";
      return;
    }

    if (!fzResults.length) return;

    // 2. Group by clean_title+year and collect resolver roots, not playback sources.
    const groups = new Map<string, Group>();
    const roots: BypassLink[] = [];

    for (const result of fzResults) {
      // Skip results with no title
      if (!result.title?.trim()) continue;

      const cleanTitle = (result.clean_title?.trim()) || result.title.trim();
      const siteYear = result.year || year;
      const key = `${cleanTitle.toLowerCase()}|${siteYear}`;

      if (!groups.has(key)) {
        groups.set(key, { cleanTitle, siteTitle: result.title, siteYear, site: result.site, pageUrl: result.page_url, links: [] });
      }
      const group = groups.get(key)!;

      const labelMap = new Map<string, string>();
      for (const ll of result.link_labels ?? []) labelMap.set(ll.url, ll.label ?? "");
      const candidates = result.ok ? result.links : [];

      for (const candidateUrl of candidates) {
        if (!adapter.canResolve(candidateUrl)) continue;
        const rawLabel = labelMap.get(candidateUrl) ?? "";
        const sizeMatch = rawLabel.match(/\b\d+(?:\.\d+)?\s*(?:bytes?|b|kib|kb|mib|mb|gib|gb|tib|tb)\b/i)?.[0];
        roots.push({
          url: candidateUrl,
          name: rawLabel || result.title,
          fileName: extractVideoContainer(rawLabel) ? rawLabel : undefined,
          size: sizeMatch,
          quality: extractVideoQuality(rawLabel, result.title) ?? undefined,
          sourcePageUrl: result.page_url,
          sourceSite: result.site,
          sourceGroupKey: key,
          releaseSource: extractReleaseSource(rawLabel, result.title) ?? undefined,
        });
      }

      // Include the index page as a resolver root so nested site and mirror links are followed.
      if (result.page_url && adapter.canResolve(result.page_url)) {
        roots.push({
          url: result.page_url,
          name: result.title,
          quality: extractVideoQuality(result.title) ?? undefined,
          sourcePageUrl: result.page_url,
          sourceSite: result.site,
          sourceGroupKey: key,
          releaseSource: extractReleaseSource(result.title) ?? undefined,
        });
      }
    }

    if (!groups.size) return;

    // Resolve index pages and their nested mirrors to validated direct-media URLs.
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

    for (const { link, validation } of bypassResolution.resolved) {
      const group = groups.get(link.sourceGroupKey ?? "");
      if (!group || group.links.some((entry) => entry.url === link.url)) continue;

      const filename = link.fileName ||
        (link.name && extractVideoContainer(link.name) ? link.name : undefined);
      const quality = extractVideoQuality(link.quality, filename, link.name, group.siteTitle) ?? undefined;
      const language = extractLanguage(filename, link.name, group.siteTitle) ?? undefined;
      const languages = extractLanguages(filename, link.name, group.siteTitle);
      const releaseSource = link.releaseSource ||
        extractReleaseSource(filename, link.name, group.siteTitle) || undefined;
      const reportedSize = extractReportedFileSize(link.size, link.name, filename);
      const validatedSize = Number(validation.source.metadata.fileSize);
      const fileSize = reportedSize ??
        (Number.isSafeInteger(validatedSize) && validatedSize > 0 ? validatedSize : undefined);
      const container = extractVideoContainer(filename, link.name)
        ?? filename?.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase()
        ?? undefined;
      const mimeType = typeof validation.source.mimeType === "string" ? validation.source.mimeType : undefined;
      const label = [releaseSource, link.sourceSite || group.site]
        .filter((part, index, parts) => Boolean(part) && parts.indexOf(part) === index)
        .join(" - ");

      group.links.push({
        url: link.url,
        label,
        quality,
        language: language ?? undefined,
        languages,
        fileSize,
        originalFilename: filename,
        container,
        releaseSource,
        originUrl: link.sourcePageUrl || group.pageUrl,
        mimeType,
      });
    }

    if (!bypassResolution.resolved.length) {
      logger.info({ query, failures: bypassResolution.failed.length }, "[fzsearch] no direct media links resolved");
      return;
    }

    // 4. TMDB-match every group concurrently
    const tmdbResults = await Promise.all(
      [...groups.values()].map(async (group) => ({
        group,
        tmdb: await fetchTmdbMatch(group.cleanTitle, group.siteYear, type),
      })),
    );

    // 5. Merge groups with the same tmdbId
    const tmdbIdToEntry = new Map<number, { group: Group; tmdb: TmdbMeta }>();
    const noTmdbEntries: Array<{ group: Group; tmdb: null }> = [];

    for (const { group, tmdb } of tmdbResults) {
      // NOTE: do NOT skip empty-link groups here — they may merge with groups that have links.
      if (tmdb) {
        if (!tmdbIdToEntry.has(tmdb.tmdbId)) {
          tmdbIdToEntry.set(tmdb.tmdbId, { group, tmdb });
        } else {
          const existing = tmdbIdToEntry.get(tmdb.tmdbId)!;
          for (const link of group.links) {
            if (!existing.group.links.some(l => l.url === link.url)) {
              existing.group.links.push(link);
            }
          }
        }
      } else {
        noTmdbEntries.push({ group, tmdb: null });
      }
    }

    const allEntries: Array<{ group: Group; tmdb: TmdbMeta | null }> = [
      ...tmdbIdToEntry.values(),
      // Only include no-tmdb entries if they have links — never create titleOnly stubs
      ...noTmdbEntries.filter(e => e.group.links.length > 0),
    ];

    // 6. Upsert + save sources for each entry
    for (const { group, tmdb } of allEntries) {
      if (!group.links.length) continue; // skip entries with no resolved links
      let mediaItem: Record<string, unknown> | null = null;
      if (tmdb) mediaItem = await getMediaItemByTmdbId(tmdb.tmdbId, type);

      // Delete any stale item that was saved with the raw site title (before clean_title fix)
      // Only delete if it has NO tmdbId — never delete canonical TMDB-matched items
      if (!mediaItem && group.siteTitle !== group.cleanTitle) {
        try {
          const db = await (await import("@workspace/db/mongo")).getMongoDb();
          const stale = await (db as unknown as { collection: (n: string) => { findOne: (q: unknown) => Promise<Record<string, unknown> | null> } })
            .collection("mediaItems").findOne({ title: group.siteTitle, mediaType: type, tmdbId: null });
          if (stale) {
            const staleId = String((stale as Record<string, unknown>)._id ?? (stale as Record<string, unknown>).id ?? "");
            // Extra safety: never delete if it has sources
            const srcCount = await (db as unknown as { collection: (n: string) => { countDocuments: (q: unknown) => Promise<number> } })
              .collection("mediaSources").countDocuments({ mediaId: staleId });
            if (staleId && srcCount === 0) {
              await deleteMediaItem(staleId);
              logger.info({ staleTitle: group.siteTitle }, "[fzsearch] deleted stale site-title item");
            }
          }
        } catch { /* best-effort */ }
      }

      if (!mediaItem) {
        try {
          mediaItem = await upsertMediaItem({
            tmdbId: tmdb?.tmdbId ?? null,
            mediaType: type,
            title: tmdb?.resolvedTitle ?? group.cleanTitle,
            releaseYear: tmdb?.releaseYear ?? (group.siteYear ? Number(group.siteYear) || undefined : undefined),
            posterPath: tmdb?.posterPath ?? null,
            metadata: {
              overview: tmdb?.overview ?? "",
              siteTitle: group.siteTitle,
              fzSearchSource: group.site,
              fetchedAt: new Date().toISOString(),
            },
          });
        } catch (err) {
          if (isDuplicateKeyError(err) && tmdb) {
            mediaItem = await getMediaItemByTmdbId(tmdb.tmdbId, type);
          } else {
            logger.warn({ err: (err as Error).message, title: group.cleanTitle }, "[fzsearch] upsert failed");
            continue;
          }
        }
      }

      if (!mediaItem?.id) continue;
      const mediaId = String(mediaItem.id);

      for (const link of group.links) {
        if (isCamOrTheaterPrint(
          link.url,
          link.originalFilename,
          link.label,
          link.quality,
          group.siteTitle,
        )) continue;

        const existingSource = await findMediaSourceByReference("direct", link.url);
        if (existingSource) {
          if (existingSource.isResolvedDdl !== true) {
            await updateMediaSource(String(existingSource.id), { isResolvedDdl: true });
          }
          continue;
        }
        try {
          await createMediaSource({
            mediaId,
            provider: "direct",
            sourceType: "direct_https",
            sourceReference: link.url,
            isResolvedDdl: true,
            originUrl: link.originUrl || group.pageUrl,
            label: link.label || group.site || null,
            quality: link.quality ?? null,
            language: link.language ?? null,
            container: link.container ?? null, mimeType: link.mimeType ?? null, fileSize: link.fileSize ?? null, duration: null,
            originalFilename: link.originalFilename ?? null,
            isActive: true, isAvailable: true, status: "available", supportsRange: false,
            streamable: isStreamable(link.url), expiresAt: null,
            audioLanguages: link.languages?.length ? link.languages : link.language ? [link.language] : [],
            subtitleLanguages: [], format: null,
            resolution: link.quality ?? null,
          });
        } catch (err) {
          if (!isDuplicateKeyError(err)) logger.warn({ err: (err as Error).message }, "[fzsearch] source save failed");
        }
      }

      logger.info({ title: group.cleanTitle, tmdbId: tmdb?.tmdbId }, "[fzsearch] saved item");

      // Background torrent discovery — fire and forget
      if (tmdb?.tmdbId) {
        void (async () => {
          try {
            const { discoverTorrents } = await import("../lib/torrentDiscovery");
            const tRes = await fetch(
              `https://api.themoviedb.org/3/${type === "tv" ? "tv" : "movie"}/${tmdb.tmdbId}?api_key=${process.env.TMDB_API_KEY ?? ""}&language=en-US`,
              { signal: AbortSignal.timeout(8_000) },
            );
            if (!tRes.ok) return;
            const tData = await tRes.json() as { imdb_id?: string };
            const imdbId = tData.imdb_id;
            if (!imdbId) return;
            const torrents = await discoverTorrents(imdbId, tmdb.resolvedTitle, tmdb.releaseYear);
            let added = 0;
            for (const torrent of torrents) {
              if (isCamOrTheaterPrint(torrent.title)) continue;
              if (await findMediaSourceByReference("torrent", torrent.magnetUri)) continue;
              await createMediaSource({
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
            if (added > 0) logger.info({ mediaId, imdbId, added }, "[fzsearch] torrent sources added");
          } catch { /* non-critical */ }
        })();
      }
    }
  } catch (error) {
    jobStatus = "error";
    throw error;
  } finally {
    if (activeJobs.get(jobKey_) === startedAt) {
      activeJobs.delete(jobKey_);
      recordCompletedJob(jobKey_, jobStatus);
    }
  }
}

// ── Route ─────────────────────────────────────────────────────────────────────

const querySchema = z.object({
  query: z.string().min(1).max(200),
  year: z.string().optional(),
  type: z.enum(["movie", "tv"]).optional(),
});

router.get("/fzsearch/status", (req, res) => {
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "query is required (max 200 chars), type must be movie or tv." });
    return;
  }
  const { query, year = "", type = "movie" } = parsed.data;
  const key = jobKey(query, year, type);
  if (isJobActive(key)) {
    res.json({ status: "searching" });
    return;
  }
  res.json({ status: completedJobStatus(key) ?? "unknown" });
});

router.get("/fzsearch", (req, res) => {
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "query is required (max 200 chars), type must be movie or tv." });
    return;
  }

  const { query, year = "", type = "movie" } = parsed.data;

  const key = jobKey(query, year, type);

  if (isJobActive(key)) {
    res.json({ status: "searching" });
    return;
  }
  const previousStatus = completedJobStatus(key);
  if (previousStatus === "done") {
    res.json({ status: "done" });
    return;
  }
  if (previousStatus === "error") completedJobs.delete(key);

  // Start background job — do NOT await
  const startedAt = Date.now();
  activeJobs.set(key, startedAt);
  void runSearchJob(query, year, type, key, startedAt).catch((err: unknown) => {
    logger.warn({ err: (err as Error).message, query }, "[fzsearch] background job failed");
  });

  logger.info({ query, year, type }, "[fzsearch] background job started");
  res.json({ status: "searching" });
});

export default router;
