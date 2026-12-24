/**
 * FZBypassBot direct search route.
 *
 * GET /api/fzsearch?query=<title>&year=<year>&type=movie|tv
 *
 * Fires the VexoraBypassBot search in the background (non-blocking) and
 * returns immediately so Heroku's 30s request limit is never hit.
 * The frontend polls /api/indexed-media until results appear.
 *
 * Responses:
 *   200 { status: "searching" }         — job started, poll indexed-media
 *   200 { status: "done", count: N }    — already finished (second call or cached)
 *   200 { status: "not_configured" }    — FZBypass env vars not set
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
  deleteMediaItem,
  isDuplicateKeyError,
} from "@workspace/db/mongo";
import { DirectMediaAdapter } from "../lib/sourceAdapters";
import { extractVideoQuality, extractLanguage } from "../lib/sourceMetadata";
import { logger } from "../lib/logger";

const router: IRouter = Router();
const IMG_BASE = "https://image.tmdb.org/t/p/w500";

// ── In-memory job dedup ───────────────────────────────────────────────────────
// Prevents duplicate background jobs for the same query within a 5-minute window.
const activeJobs = new Map<string, number>(); // key → started timestamp

function jobKey(query: string, year: string, type: string) {
  return `${query.toLowerCase()}|${year}|${type}`;
}

function isJobActive(key: string): boolean {
  const ts = activeJobs.get(key);
  if (!ts) return false;
  if (Date.now() - ts > 5 * 60 * 1000) {
    activeJobs.delete(key);
    return false;
  }
  return true;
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

// ── Background search job ─────────────────────────────────────────────────────

async function runSearchJob(query: string, year: string, type: "movie" | "tv", jobKey_: string): Promise<void> {
  const adapter = new DirectMediaAdapter();

  try {
    // 1. VexoraBypassBot /search-and-bypass — all supported sites, max 10 hits
    let fzResults: Awaited<ReturnType<typeof fzSearchAndBypass>> = [];
    try {
      fzResults = await fzSearchAndBypass(query, year);
      if (fzResults.length === 0 && year) {
        fzResults = await fzSearchAndBypass(query);
      }
      logger.info({ query, resultCount: fzResults.length }, "[fzsearch] VexoraBypassBot complete");
    } catch (err) {
      logger.warn({ err: (err as Error).message }, "[fzsearch] VexoraBypassBot failed");
      return;
    }

    if (!fzResults.length) return;

    // 2. Group by clean_title+year — each distinct movie = one group
    // Include ALL results (even failed ones) — store page URLs for playback-time resolution
    const groups = new Map<string, Group>();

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

      // If bypass succeeded, collect the intermediate hub links
      if (result.ok && result.links.length) {
        const labelMap = new Map<string, string>();
        for (const ll of result.link_labels ?? []) labelMap.set(ll.url, ll.label ?? "");

        for (const link of result.links) {
          if (!adapter.canResolve(link) || group.links.some(l => l.url === link)) continue;
          const rawLabel = labelMap.get(link) ?? "";
          const quality = extractVideoQuality(rawLabel) ?? extractVideoQuality(result.title) ?? undefined;
          const language = extractLanguage(rawLabel, result.title) ?? undefined;
          group.links.push({ url: link, label: rawLabel || result.title, quality, language });
        }
      }

      // Always store the page URL itself as a fallback source (resolved at playback via VexoraBypassBot /bypass)
      // This covers cases where the bypass failed but the page URL is valid
      if (result.page_url && adapter.canResolve(result.page_url) && !group.links.some(l => l.url === result.page_url)) {
        group.links.push({
          url: result.page_url,
          label: result.site,
          quality: extractVideoQuality(result.title) ?? undefined,
          language: extractLanguage(result.title) ?? undefined,
        });
      }
    }

    if (!groups.size) return;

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
      if (!group.links.length) continue;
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
      ...noTmdbEntries,
    ];

    // 6. Upsert + save sources for each entry
    for (const { group, tmdb } of allEntries) {
      let mediaItem: Record<string, unknown> | null = null;
      if (tmdb) mediaItem = await getMediaItemByTmdbId(tmdb.tmdbId, type);

      // Delete any stale item that was saved with the raw site title (before clean_title fix)
      if (!mediaItem && group.siteTitle !== group.cleanTitle) {
        try {
          const db = await (await import("@workspace/db/mongo")).getMongoDb();
          const stale = await (db as unknown as { collection: (n: string) => { findOne: (q: unknown) => Promise<Record<string, unknown> | null> } })
            .collection("mediaItems").findOne({ title: group.siteTitle, mediaType: type, tmdbId: null });
          if (stale) {
            const staleId = String((stale as Record<string, unknown>)._id ?? (stale as Record<string, unknown>).id ?? "");
            if (staleId) {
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
        if (await findMediaSourceByReference("direct", link.url)) continue;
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
        } catch (err) {
          if (!isDuplicateKeyError(err)) logger.warn({ err: (err as Error).message }, "[fzsearch] source save failed");
        }
      }

      logger.info({ title: group.cleanTitle, tmdbId: tmdb?.tmdbId }, "[fzsearch] saved item");
    }
  } finally {
    activeJobs.delete(jobKey_);
  }
}

// ── Route ─────────────────────────────────────────────────────────────────────

const querySchema = z.object({
  query: z.string().min(1).max(200),
  year: z.string().optional(),
  type: z.enum(["movie", "tv"]).optional(),
});

router.get("/fzsearch", (req, res) => {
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

  const key = jobKey(query, year, type);

  if (isJobActive(key)) {
    // Job already running — tell the frontend to keep polling
    res.json({ status: "searching" });
    return;
  }

  // Start background job — do NOT await
  activeJobs.set(key, Date.now());
  void runSearchJob(query, year, type, key).catch((err: unknown) => {
    logger.warn({ err: (err as Error).message, query }, "[fzsearch] background job failed");
    activeJobs.delete(key);
  });

  logger.info({ query, year, type }, "[fzsearch] background job started");
  res.json({ status: "searching" });
});

export default router;
