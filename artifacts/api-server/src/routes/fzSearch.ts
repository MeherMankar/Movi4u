/**
 * FZBypassBot direct search route.
 *
 * GET /api/fzsearch?query=<title>&year=<year>&type=movie|tv
 *
 * When the local indexed-media catalog has no match for a query, this endpoint
 * calls VexoraBypassBot's /search-and-bypass directly with the raw user query
 * (not a TMDB-resolved title), finds download sources, saves them to MongoDB,
 * and returns the ingested media items.
 *
 * This bypasses the TMDB lookup requirement — useful when TMDB doesn't know
 * about a title or when the user query differs from the TMDB title.
 *
 * Responses:
 *   200 { status: "found",        results: IndexedMedia[], sourceCount }
 *   200 { status: "not_found",    message }
 *   200 { status: "not_configured" }
 */

import { Router, type IRouter } from "express";
import { z } from "zod";
import { fzSearch, fzSearchAndBypass, fzConfigured } from "../lib/fzbypassClient";
import { bypassUrl } from "../lib/bypassClient";
import {
  upsertMediaItem,
  createMediaSource,
  findMediaSourceByReference,
  getMediaSourcesByMediaId,
  getMediaItemByTmdbId,
  isDuplicateKeyError,
} from "@workspace/db/mongo";
import { DirectMediaAdapter } from "../lib/sourceAdapters";
import { extractVideoQuality } from "../lib/sourceMetadata";
import { logger } from "../lib/logger";

const router: IRouter = Router();

const IMG_BASE = "https://image.tmdb.org/t/p/w500";

function isStreamable(url: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase();
    if (h === "t.me" || h === "telegram.me" || h === "telegram.dog") return false;
    if (h.includes("gofile.io") && url.includes("/d/")) return false;
    if (h.includes("pixeldrain") && url.includes("/u/")) return false;
    return true;
  } catch { return false; }
}

async function fetchTmdbMatch(
  title: string,
  year: string,
  mediaType: "movie" | "tv",
): Promise<{ tmdbId: number; resolvedTitle: string; releaseYear?: number; posterPath: string | null; overview: string } | null> {
  const key = process.env.TMDB_API_KEY ?? "";
  if (!key) return null;
  try {
    const params = new URLSearchParams({ api_key: key, query: title, language: "en-US", page: "1", include_adult: "false" });
    if (year) params.set("year", year);
    const url = `https://api.themoviedb.org/3/search/${mediaType}?${params}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    if (!res.ok) return null;
    const data = await res.json() as { results?: Array<Record<string, unknown>> };
    const hit = data.results?.[0];
    if (!hit || !Number.isSafeInteger(hit.id as number)) return null;
    const rawDate = String((hit.release_date ?? hit.first_air_date) ?? "");
    return {
      tmdbId: hit.id as number,
      resolvedTitle: String((hit.title ?? hit.name) ?? title),
      releaseYear: rawDate ? Number(rawDate.slice(0, 4)) || undefined : undefined,
      posterPath: hit.poster_path ? `${IMG_BASE}${hit.poster_path}` : null,
      overview: String(hit.overview ?? ""),
    };
  } catch { return null; }
}

const querySchema = z.object({
  query: z.string().min(1).max(200),
  year: z.string().optional(),
  type: z.enum(["movie", "tv"]).optional(),
});

router.get("/fzsearch", async (req, res) => {
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "query is required (max 200 chars), type must be movie or tv." });
    return;
  }

  const { query, year = "", type = "movie" } = parsed.data;

  if (!fzConfigured()) {
    res.json({ status: "not_configured" });
    return;
  }

  logger.info({ query, year, type }, "[fzsearch] starting VexoraBypassBot search");

  // 1. Call VexoraBypassBot /search-and-bypass with the raw user query
  let fzResults: Awaited<ReturnType<typeof fzSearchAndBypass>> = [];
  try {
    fzResults = await fzSearchAndBypass(query, year);
    if (fzResults.length === 0 && year) {
      // Retry without year for broader match
      fzResults = await fzSearchAndBypass(query);
    }
    logger.info({ query, resultCount: fzResults.length }, "[fzsearch] VexoraBypassBot search complete");
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "[fzsearch] VexoraBypassBot search failed");
    res.json({ status: "not_found", message: "Search failed." });
    return;
  }

  if (!fzResults.length) {
    res.json({ status: "not_found", message: "No results found on any source site." });
    return;
  }

  // 2. Group hits by their title (each unique site title = one media item)
  //    Site titles look like: "Avengers Doomsday (2026) [Hindi-English] 1080p 720p 480p"
  //    Strip quality/language suffixes to get the clean title + year for TMDB matching.
  const QUALITY_STRIP_RE = /[\[(].*?[\])]|\b(2160p|4k|1080p|720p|480p|360p)\b.*$/gi;
  const YEAR_RE = /\b((?:19|20)\d{2})\b/;

  interface GroupedResult {
    cleanTitle: string;
    siteTitle: string;
    siteYear: string;
    site: string;
    pageUrl: string;
    links: Array<{ url: string; label: string; quality?: string; language?: string }>;
  }

  const groups = new Map<string, GroupedResult>();
  const adapter = new DirectMediaAdapter();

  for (const result of fzResults) {
    if (!result.ok || !result.links.length) continue;

    // Derive a clean title from the site title
    const siteTitle = result.title || query;
    const siteYear = result.year || year || (YEAR_RE.exec(siteTitle)?.[1] ?? "");
    const cleanTitle = siteTitle.replace(QUALITY_STRIP_RE, "").replace(/[()]/g, "").trim() || query;

    const groupKey = `${cleanTitle.toLowerCase()}|${siteYear}`;
    if (!groups.has(groupKey)) {
      groups.set(groupKey, { cleanTitle, siteTitle, siteYear, site: result.site, pageUrl: result.page_url, links: [] });
    }
    const group = groups.get(groupKey)!;

    // Build label map
    const labelMap = new Map<string, string>();
    if (result.link_labels) {
      for (const ll of result.link_labels) labelMap.set(ll.url, ll.label ?? "");
    }

    for (const link of result.links) {
      if (!adapter.canResolve(link)) continue;
      const rawLabel = labelMap.get(link) ?? "";
      const quality = extractVideoQuality(rawLabel, siteTitle) ?? undefined;
      const langMatch = rawLabel.match(/\[([^\]]+)\]/) ?? siteTitle.match(/\[([^\]]+)\]/);
      const language = langMatch ? langMatch[1].trim() : undefined;
      if (!group.links.some(l => l.url === link)) {
        group.links.push({ url: link, label: rawLabel, quality, language });
      }
    }
  }

  if (!groups.size) {
    res.json({ status: "not_found", message: "Sources found but no playable links extracted." });
    return;
  }

  // 3. Second-pass betafiles bypass on page URLs
  const topPageUrls = [...new Set(fzResults.slice(0, 2).map(r => r.page_url))];
  await Promise.allSettled(topPageUrls.map(async (pageUrl) => {
    try {
      const bypassed = await bypassUrl(pageUrl);
      if (!bypassed.success) return;
      for (const link of bypassed.links) {
        if (!adapter.canResolve(link.url)) continue;
        for (const group of groups.values()) {
          if (!group.links.some(l => l.url === link.url)) {
            group.links.push({ url: link.url, label: link.name ?? "", quality: link.quality, language: undefined });
          }
        }
      }
    } catch { /* ignore */ }
  }));

  // 4. For each group, try to match to a TMDB item, then upsert + save sources
  const savedItems: Array<{ id: string; tmdbId: number | null; mediaType: string; title: string; releaseYear: number | null; overview: string; sourceCount: number }> = [];

  for (const group of groups.values()) {
    if (!group.links.length) continue;

    // Try TMDB match (best-effort, non-blocking)
    const tmdbMatch = await fetchTmdbMatch(group.cleanTitle, group.siteYear, type);

    let mediaItem: Record<string, unknown> | null = null;

    // If we got a TMDB match, check if it's already in DB
    if (tmdbMatch) {
      mediaItem = await getMediaItemByTmdbId(tmdbMatch.tmdbId, type);
    }

    // Upsert the media item
    if (!mediaItem) {
      try {
        mediaItem = await upsertMediaItem({
          tmdbId: tmdbMatch?.tmdbId ?? null,
          mediaType: type,
          title: tmdbMatch?.resolvedTitle ?? group.cleanTitle,
          releaseYear: tmdbMatch?.releaseYear ?? (group.siteYear ? Number(group.siteYear) : undefined),
          posterPath: tmdbMatch?.posterPath ?? null,
          metadata: {
            overview: tmdbMatch?.overview ?? "",
            siteTitle: group.siteTitle,
            fzSearchSource: group.site,
            fetchedAt: new Date().toISOString(),
          },
        });
      } catch (err) {
        if (isDuplicateKeyError(err) && tmdbMatch) {
          mediaItem = await getMediaItemByTmdbId(tmdbMatch.tmdbId, type);
        } else {
          logger.warn({ err: (err as Error).message }, "[fzsearch] upsert failed");
          continue;
        }
      }
    }

    if (!mediaItem?.id) continue;
    const mediaId = String(mediaItem.id);

    // Save sources
    let savedCount = 0;
    for (const link of group.links) {
      if (await findMediaSourceByReference("direct", link.url)) { savedCount++; continue; }
      try {
        await createMediaSource({
          mediaId,
          provider: "direct",
          sourceType: "direct_https",
          sourceReference: link.url,
          originUrl: group.pageUrl,
          label: link.label || group.site || null,
          quality: link.quality ?? null,
          language: link.language ?? null,
          container: null, mimeType: null, fileSize: null, duration: null,
          isActive: true, isAvailable: true, status: "available", supportsRange: false,
          streamable: isStreamable(link.url), expiresAt: null,
          audioLanguages: link.language ? [link.language] : [],
          subtitleLanguages: [], format: null,
          resolution: link.quality ?? null,
        });
        savedCount++;
      } catch (err) {
        if (!isDuplicateKeyError(err)) logger.warn({ err: (err as Error).message }, "[fzsearch] source save failed");
      }
    }

    if (savedCount > 0) {
      const sources = await getMediaSourcesByMediaId(mediaId);
      const activeCount = sources.filter(s => s.isActive !== false && s.isAvailable !== false).length;
      savedItems.push({
        id: mediaId,
        tmdbId: (mediaItem.tmdbId as number) ?? null,
        mediaType: type,
        title: String(mediaItem.title ?? group.cleanTitle),
        releaseYear: (mediaItem.releaseYear as number) ?? null,
        overview: String((mediaItem.metadata as Record<string, unknown>)?.overview ?? ""),
        sourceCount: activeCount,
      });
    }
  }

  logger.info({ query, savedItems: savedItems.length }, "[fzsearch] done");

  if (!savedItems.length) {
    res.json({ status: "not_found", message: "No playable sources could be saved." });
    return;
  }

  res.json({ status: "found", results: savedItems, sourceCount: savedItems.reduce((n, i) => n + i.sourceCount, 0) });
});

export default router;
