/**
 * On-demand fetch — find and ingest sources for a title not in the catalog.
 *
 * GET /api/on-demand
 *   Checks catalog. If the title is already there with active sources, returns
 *   { status: "found", ... } immediately.
 *   Otherwise kicks off a background job and returns { status: "searching", jobId }.
 *
 * GET /api/on-demand/status?jobId=<id>
 *   Poll for job completion.
 *   Returns { status: "searching" | "found" | "not_found" | "error", ... }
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

// ── In-memory job store (TTL 10 min) ─────────────────────────────────────────
type JobStatus = "searching" | "found" | "not_found" | "error";
interface Job {
  status: JobStatus;
  media?: Record<string, unknown>;
  sourceCount?: number;
  error?: string;
  createdAt: number;
}
const jobs = new Map<string, Job>();

function cleanupOldJobs() {
  const cutoff = Date.now() - 10 * 60 * 1000;
  for (const [id, job] of jobs) {
    if (job.createdAt < cutoff) jobs.delete(id);
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function isStreamable(url: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase();
    if (h.includes("googleusercontent.com")) return false;
    if (h === "t.me" || h === "telegram.me" || h === "telegram.dog") return false;
    if (h.includes("gofile.io") && url.includes("/d/")) return false;
    if (h.includes("pixeldrain") && url.includes("/u/")) return false;
    return true;
  } catch {
    return false;
  }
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
    return res.ok ? (await res.json() as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

// ── Core background work ──────────────────────────────────────────────────────
async function runOnDemandJob(
  jobId: string,
  tmdbId: number,
  type: "movie" | "tv",
  title: string,
  year: string | undefined,
) {
  const adapter = new DirectMediaAdapter();

  try {
    // 1. FZBypassBot search-and-bypass
    let fzResults: Awaited<ReturnType<typeof fzSearchAndBypass>> = [];
    try {
      fzResults = await fzSearchAndBypass(title, year);
    } catch (err) {
      console.warn("[on-demand] fzSearchAndBypass failed:", (err as Error).message);
    }

    // 2. Collect valid direct links from FZBypass HTML results
    const allLinks: Array<{ url: string; site: string; pageUrl: string; label?: string }> = [];

    for (const result of fzResults) {
      if (!result.ok) continue;
      for (const link of result.links) {
        if (adapter.canResolve(link) && !allLinks.some(l => l.url === link)) {
          allLinks.push({ url: link, site: result.site, pageUrl: result.page_url });
        }
      }
    }

    // 3. Second-pass bypass on top page URLs using the betafiles API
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

    if (!allLinks.length) {
      jobs.set(jobId, { ...jobs.get(jobId)!, status: "not_found", error: "No playable sources resolved." });
      return;
    }

    // 4. Upsert mediaItem
    let mediaItem = await getMediaItemByTmdbId(tmdbId, type);
    if (!mediaItem) {
      const tmdbData = await fetchTmdbMeta(tmdbId, type);
      const resolvedTitle = String((tmdbData.title as string) ?? (tmdbData.name as string) ?? title);
      const releaseYear = Number(String((tmdbData.release_date as string) ?? (tmdbData.first_air_date as string) ?? year ?? "").slice(0, 4)) || undefined;
      const posterPath = tmdbData.poster_path ? `${IMG_BASE}${tmdbData.poster_path}` : null;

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

    if (!mediaItem?.id) throw new Error("Failed to save media item.");
    const mediaId = String(mediaItem.id);

    // 5. Save sources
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

    jobs.set(jobId, {
      status: savedCount > 0 ? "found" : "not_found",
      media: {
        id: mediaId,
        tmdbId: mediaItem.tmdbId ?? tmdbId,
        mediaType: mediaItem.mediaType,
        title: mediaItem.title,
        posterPath: mediaItem.posterPath ?? null,
      },
      sourceCount: savedCount,
      createdAt: jobs.get(jobId)!.createdAt,
    });
  } catch (err) {
    console.error("[on-demand] job failed:", (err as Error).message);
    jobs.set(jobId, {
      ...jobs.get(jobId)!,
      status: "error",
      error: (err as Error).message,
    });
  }
}

// ── Routes ────────────────────────────────────────────────────────────────────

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
  cleanupOldJobs();

  // Already in catalog with active sources → return immediately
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
        media: {
          id: existing.id,
          tmdbId: existing.tmdbId,
          mediaType: existing.mediaType,
          title: existing.title,
          posterPath: existing.posterPath ?? null,
        },
        sourceCount: active.length,
      });
      return;
    }
  }

  // FZBypass not configured
  if (!fzConfigured()) {
    res.json({ status: "not_found", message: "On-demand fetch not configured." });
    return;
  }

  // Kick off background job, respond immediately
  const jobId = randomUUID();
  jobs.set(jobId, { status: "searching", createdAt: Date.now() });

  // Fire and forget — do NOT await
  void runOnDemandJob(jobId, tmdbId, type, title, year);

  res.json({ status: "searching", jobId });
});

router.get("/on-demand/status", (req, res) => {
  const jobId = typeof req.query.jobId === "string" ? req.query.jobId : "";
  if (!jobId) {
    res.status(400).json({ error: "jobId is required." });
    return;
  }
  const job = jobs.get(jobId);
  if (!job) {
    res.status(404).json({ error: "Job not found or expired." });
    return;
  }
  res.json(job);
});

export default router;
