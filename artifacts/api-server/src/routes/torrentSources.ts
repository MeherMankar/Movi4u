/**
 * Torrent source discovery and management endpoints.
 *
 * POST /api/media/:id/discover-torrents  — find magnet links and save as torrent sources
 * GET  /api/media/:id/torrent-sources    — list existing torrent sources for a media item
 */

import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAuth, requireOwner, type AuthenticatedRequest } from "../lib/auth";
import { discoverTorrents } from "../lib/torrentDiscovery";
import { isCamOrTheaterPrint } from "../lib/sourceMetadata";
import { logger } from "../lib/logger";
import {
  getMediaItemById,
  getMediaItemByTmdbId,
  createMediaSource,
  findMediaSourceByReference,
  getMediaSourcesByMediaId,
} from "@workspace/db/mongo";

const router: IRouter = Router();
const TMDB_KEY = process.env.TMDB_API_KEY ?? "";

/** Fetch IMDB ID for a tmdbId via TMDB API. Returns null on failure. */
async function fetchImdbId(tmdbId: number, mediaType: string): Promise<string | null> {
  if (!TMDB_KEY) return null;
  try {
    const res = await fetch(
      `https://api.themoviedb.org/3/${mediaType === "tv" ? "tv" : "movie"}/${tmdbId}?api_key=${TMDB_KEY}&language=en-US`,
      { signal: AbortSignal.timeout(8_000) },
    );
    if (!res.ok) return null;
    const data = await res.json() as { imdb_id?: string };
    return data.imdb_id ?? null;
  } catch {
    return null;
  }
}

// ── POST /api/media/:id/discover-torrents ──────────────────────────────────────

router.post("/media/:id/discover-torrents", requireAuth, requireOwner, async (req: AuthenticatedRequest, res) => {
  const mediaId = typeof req.params.id === "string" ? req.params.id : "";
  if (!mediaId) {
    res.status(400).json({ error: "Invalid media ID." });
    return;
  }

  const media = await getMediaItemById(mediaId)
    || (
      /^\d+$/.test(mediaId)
        ? (await getMediaItemByTmdbId(Number(mediaId), "movie") || await getMediaItemByTmdbId(Number(mediaId), "tv"))
        : null
    );

  if (!media) {
    res.status(404).json({ error: "Media item not found." });
    return;
  }

  const title = String(media.title ?? "");
  const tmdbId = Number(media.tmdbId);
  const mediaType = String(media.mediaType ?? "movie");
  const releaseYear = Number(media.releaseYear) || undefined;
  const resolvedMediaId = String(media.id);

  if (!title) {
    res.status(422).json({ error: "Media item has no title." });
    return;
  }

  // Get IMDB ID — stored on media item or fetch from TMDB
  let imdbId: string | null = typeof (media as Record<string, unknown>).imdbId === "string"
    ? (media as Record<string, unknown>).imdbId as string
    : null;

  if (!imdbId && tmdbId) {
    imdbId = await fetchImdbId(tmdbId, mediaType);
  }

  if (!imdbId) {
    res.status(422).json({ error: "Could not determine IMDB ID for this media item. TMDB lookup failed." });
    return;
  }

  // Discover torrents from all sources
  const torrents = await discoverTorrents(imdbId, title, releaseYear);
  if (!torrents.length) {
    res.status(404).json({ error: "No torrents found for this title.", imdbId });
    return;
  }

  // Save each new torrent as a mediaSource
  let added = 0;
  let skipped = 0;
  const savedSources: Array<Record<string, unknown>> = [];

  for (const torrent of torrents) {
    // Skip cam/theater prints
    if (isCamOrTheaterPrint(torrent.title, torrent.quality, torrent.releaseType)) {
      skipped++;
      continue;
    }

    // Skip duplicates
    const existing = await findMediaSourceByReference("torrent", torrent.magnetUri);
    if (existing) {
      skipped++;
      continue;
    }

    try {
      const source = await createMediaSource({
        mediaId: resolvedMediaId,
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

      if (source) {
        added++;
        savedSources.push({
          id: source.id,
          magnetUri: torrent.magnetUri,
          quality: torrent.quality,
          releaseType: torrent.releaseType,
          sizeBytes: torrent.sizeBytes,
          seeds: torrent.seeds,
          source: torrent.source,
        });
      }
    } catch (err) {
      logger.warn({ err: (err as Error).message, magnetUri: torrent.magnetUri }, "[torrentSources] Failed to save source");
      skipped++;
    }
  }

  logger.info({ mediaId: resolvedMediaId, title, imdbId, added, skipped }, "[torrentSources] Discovery complete");
  res.json({ added, skipped, total: torrents.length, imdbId, sources: savedSources });
});

// ── GET /api/media/:id/torrent-sources ─────────────────────────────────────────

router.get("/media/:id/torrent-sources", async (req, res) => {
  const mediaId = typeof req.params.id === "string" ? req.params.id : "";
  if (!mediaId) {
    res.status(400).json({ error: "Invalid media ID." });
    return;
  }

  const media = await getMediaItemById(mediaId);
  if (!media) {
    res.status(404).json({ error: "Media item not found." });
    return;
  }

  const sources = await getMediaSourcesByMediaId(String(media.id));
  const torrentSources = sources
    .filter((s) => s.provider === "torrent" && s.isActive !== false)
    .map((s) => ({
      id: s.id,
      magnetUri: s.sourceReference,
      quality: s.quality,
      label: s.label,
      fileSize: s.fileSize,
      isAvailable: s.isAvailable,
    }));

  res.json({ sources: torrentSources });
});

export default router;
