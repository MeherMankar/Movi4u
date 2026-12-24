/**
 * FZBypassBot direct search route.
 *
 * GET /api/fzsearch?query=<title>&year=<year>&type=movie|tv
 *
 * When the local indexed-media catalog has no match, this endpoint calls
 * VexoraBypassBot /search-and-bypass with the raw user query, then TMDB-matches
 * every unique clean title returned (not just the first), saves all of them to
 * MongoDB with quality/language labels, and returns the ingested items.
 *
 * Responses:
 *   200 { status: "found",        results: SavedItem[], sourceCount }
 *   200 { status: "not_found",    message }
 *   200 { status: "not_configured" }
 */

import { Router, type IRouter } from "express";
import { z } from "zod";
import { fzSearchAndBypass, fzConfigured } from "../lib/fzbypassClient";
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
import { extractVideoQuality, extractLanguage } from "../lib/sourceMetadata";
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

// ── TMDB helpers ──────────────────────────────────────────────────────────────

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
  try {
    const params = new URLSearchParams({ api_key: key, query: title, language: "en-US", page: "1", include_adult: "false" });
    if (year) params.set("year", year);
    const res = await fetch(`https://api.themoviedb.org/3/search/${mediaType}?${params}`, { signal: AbortSignal.timeout(8_000) });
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

// ── Source helpers ────────────────────────────────────────────────────────────

interface LinkEntry {
  url: string;
  label: string;
  quality?: string;
  language?: string;
}

interface Group {
  cleanTitle: string;
  siteTitle: string;
  siteYear: string;
  site: string;
  pageUrl: string;
  links: LinkEntry[];
}

// ── Route ─────────────────────────────────────────────────────────────────────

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
      fzResults = await fzSearchAndBypass(query);
    }
    logger.info({ query, resultCount: fzResults.length }, "[fzsearch] VexoraBypassBot complete");
  } catch (err) {
    logger.warn({ err: (err as Error).message }, "[fzsearch] VexoraBypassBot failed");
    res.json({ status: "not_found", message: "Search failed." });
    return;
  }

  if (!fzResults.length) {
    res.json({ status: "not_found", message: "No results found on any source site." });
    return;
  }

  // 2. Group results by clean_title + year — each unique title = one media item
  const adapter = new DirectMediaAdapter();
  const groups = new Map<string, Group>();

  for (const result of fzResults) {
    if (!result.ok || !result.links.length) continue;

    // Use the clean_title VexoraBypassBot now provides, fall back to local strip
    const cleanTitle = (result.clean_title?.trim()) || result.title.trim();
    const siteYear = result.year || year;
    const groupKey = `${cleanTitle.toLowerCase()}|${siteYear}`;

    if (!groups.has(groupKey)) {
      groups.set(groupKey, {
        cleanTitle,
        siteTitle: result.title,
        siteYear,
        site: result.site,
        pageUrl: result.page_url,
        links: [],
      });
    }
    const group = groups.get(groupKey)!;

    // Build label map from link_labels
    const labelMap = new Map<string, string>();
    for (const ll of result.link_labels ?? []) labelMap.set(ll.url, ll.label ?? "");

    for (const link of result.links) {
      if (!adapter.canResolve(link) || group.links.some(l => l.url === link)) continue;
      const rawLabel = labelMap.get(link) ?? "";
      // Quality: prefer per-link label (exact for this file), fall back to page title
      const quality = extractVideoQuality(rawLabel) ?? extractVideoQuality(result.title) ?? undefined;
      // Language: prefer per-link label tokens, fall back to page title bracket tag
      const language = extractLanguage(rawLabel, result.title) ?? undefined;
      group.links.push({ url: link, label: rawLabel || result.title, quality, language });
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

  // 4. TMDB-match every unique group concurrently
  //    Each group gets its own TMDB search using its clean title.
  //    Multiple groups (e.g. 1080p and 4K variants from different sites) that
  //    resolve to the same tmdbId will be merged into one media item.
  const tmdbResults = await Promise.all(
    [...groups.values()].map(async (group) => {
      const tmdb = await fetchTmdbMatch(group.cleanTitle, group.siteYear, type);
      return { group, tmdb };
    }),
  );

  // 5. Upsert each media item and save sources
  interface SavedItem {
    id: string;
    tmdbId: number | null;
    mediaType: string;
    title: string;
    releaseYear: number | null;
    overview: string;
    sourceCount: number;
  }

  // De-duplicate: if two groups resolve to the same tmdbId, merge their links
  const tmdbIdToGroup = new Map<number, { group: Group; tmdb: TmdbMeta }>();
  const noTmdbGroups: Array<{ group: Group; tmdb: null }> = [];

  for (const { group, tmdb } of tmdbResults) {
    if (!group.links.length) continue;
    if (tmdb) {
      if (!tmdbIdToGroup.has(tmdb.tmdbId)) {
        tmdbIdToGroup.set(tmdb.tmdbId, { group, tmdb });
      } else {
        // Merge links into the existing group for this tmdbId
        const existing = tmdbIdToGroup.get(tmdb.tmdbId)!;
        for (const link of group.links) {
          if (!existing.group.links.some(l => l.url === link.url)) {
            existing.group.links.push(link);
          }
        }
      }
    } else {
      noTmdbGroups.push({ group, tmdb: null });
    }
  }

  const allEntries: Array<{ group: Group; tmdb: TmdbMeta | null }> = [
    ...tmdbIdToGroup.values(),
    ...noTmdbGroups,
  ];

  const savedItems: SavedItem[] = [];

  for (const { group, tmdb } of allEntries) {
    // Check if already in DB
    let mediaItem: Record<string, unknown> | null = null;
    if (tmdb) {
      mediaItem = await getMediaItemByTmdbId(tmdb.tmdbId, type);
    }

    // Upsert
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
      logger.info({ title: group.cleanTitle, tmdbId: tmdb?.tmdbId, savedCount }, "[fzsearch] saved item");
    }
  }

  logger.info({ query, savedItems: savedItems.length }, "[fzsearch] done");

  if (!savedItems.length) {
    res.json({ status: "not_found", message: "No playable sources could be saved." });
    return;
  }

  res.json({
    status: "found",
    results: savedItems,
    sourceCount: savedItems.reduce((n, i) => n + i.sourceCount, 0),
  });
});

export default router;
