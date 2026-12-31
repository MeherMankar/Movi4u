import { Router, type IRouter } from "express";
import { normalizeMimeType } from "../lib/sourceMimeType";
import { findSourceAdapter } from "../lib/sourceResolver";
import { isBypassResolverUrl } from "../lib/bypassClient";
import { isCdnUrlExpired, parseCdnExpiresAt } from "../lib/cdnExpiry";
import {
  savePlaybackProgress,
  getPlaybackHistory,
  getUserPlaybackHistory,
  deletePlaybackHistory,
  isDuplicateKeyError,
  getMediaSourceById,
  getMediaItemById,
  createPlaybackSession,
  getMediaSourcesByMediaId,
  createMediaSource,
  updateMediaSource,
  deleteMediaSource,
  updateSourceHealth,
  findMediaSourceByReference,
  getMediaItemByTmdbId,
  addToWatchlist,
  removeFromWatchlist,
  getWatchlistItem,
  getUserWatchlist,
  getContinueWatching,
  createPlaybackFailure,
} from "@workspace/db/mongo";
import { bypassUrl, type BypassLink } from "../lib/bypassClient";
import { resolveBypassLinks } from "../lib/bypassResolution";
import { refreshMediaSources, saveResolvedSources } from "../lib/mediaSourceRefresh";
import { optionalAuth, requireAuth, requireOwner, type AuthenticatedRequest } from "../lib/auth";
import { createPlaybackToken, getPlaybackSessionTtlSeconds } from "../lib/playbackToken";
import { createHash, randomUUID } from "node:crypto";
import { createRateLimiter } from "../lib/rateLimit";
import { z } from "zod";
import {
  DirectMediaAdapter,
  assertPublicDestination,
  canStreamTelegramSource,
  requiresProviderPageResolution,
  TelegramMediaAdapter,
} from "../lib/sourceAdapters";
import {
  extractLanguages,
  extractVideoQuality,
  isCamOrTheaterPrint,
  rankVideoQualityLinks,
  sameVideoQuality,
} from "../lib/sourceMetadata";
import { telegramExternalUrl } from "../lib/telegramStream";
import { logger } from "../lib/logger";
import { canRefreshSourceReference, persistRefreshedSourceReference } from "../lib/sourceReferenceUpdate";
import { parseCorsOrigins } from "../lib/corsConfig";
import { isValidWebTorrentMagnet } from "../lib/webTorrentMagnet";
import { searchArchivePublicDomainTorrents } from "../lib/archiveTorrentDiscovery";

const router: IRouter = Router();
const playbackLimiter = createRateLimiter({
  windowMs: Number(process.env.PLAYBACK_RATE_WINDOW_MS || 10 * 60 * 1000),
  limit: Number(process.env.PLAYBACK_RATE_LIMIT || 60),
  name: "playback",
});
const refreshLinksLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  limit: 5,
  name: "refresh-links",
});
const torrentDiscoveryLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  limit: 10,
  name: "torrent-discovery",
});
const PLAYBACK_RESOLUTION_TIMEOUT_MS = 22_000;

async function recordPlaybackFailure(input: { mediaId: string; sourceId: string; category: string; safeMessage: string }) {
  await createPlaybackFailure({ ...input, correlationId: randomUUID() }).catch((error) => {
    logger.warn({ err: error instanceof Error ? error.message : String(error) }, "playback failure persistence failed");
  });
}

router.get("/watchlist", requireAuth, async (req: AuthenticatedRequest, res) => {
  const limit = typeof req.query.limit === "string" ? Number(req.query.limit) : 100;
  res.json({ items: await getUserWatchlist(String(req.authUser?.id), limit) });
});

router.post("/watchlist", requireAuth, async (req: AuthenticatedRequest, res) => {
  const parsed = z.object({
    mediaId: z.string().min(1).max(100),
    mediaType: z.enum(["movie", "tv", "anime"]),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid watchlist data." });
    return;
  }
  const item = await addToWatchlist({
    userId: String(req.authUser?.id),
    mediaId: parsed.data.mediaId,
    mediaType: parsed.data.mediaType,
  });
  res.status(201).json({ item });
});

router.delete("/watchlist/:mediaId", requireAuth, async (req: AuthenticatedRequest, res) => {
  const mediaId = typeof req.params.mediaId === "string" ? req.params.mediaId : "";
  res.json({ deleted: await removeFromWatchlist(String(req.authUser?.id), mediaId) });
});

router.get("/watchlist/:mediaId", requireAuth, async (req: AuthenticatedRequest, res) => {
  const mediaId = typeof req.params.mediaId === "string" ? req.params.mediaId : "";
  res.json({ item: await getWatchlistItem(String(req.authUser?.id), mediaId) });
});

router.get("/playback/continue", requireAuth, async (req: AuthenticatedRequest, res) => {
  const limit = typeof req.query.limit === "string" ? Number(req.query.limit) : 100;
  res.json({ items: await getContinueWatching(String(req.authUser?.id), limit) });
});

const sourceCreateSchema = z.object({
  provider: z.enum(["telegram", "direct", "torrent"]),
  sourceType: z.enum(["telegram", "direct_http", "direct_https", "webtorrent"]),
  sourceReference: z.string().min(1).max(4096),
  label: z.string().trim().max(100).optional(),
  originalFilename: z.string().trim().max(500).nullable().optional(),
  quality: z.string().trim().max(50).nullable().optional(),
  resolution: z.string().trim().max(20).nullable().optional(),
  language: z.string().trim().max(20).nullable().optional(),
  audioLanguages: z.array(z.string().trim().max(20)).optional(),
  subtitleLanguages: z.array(z.string().trim().max(20)).optional(),
  format: z.string().trim().max(50).nullable().optional(),
  container: z.string().trim().max(50).nullable().optional(),
  mimeType: z.string().trim().max(100).nullable().optional(),
  fileSize: z.number().int().nonnegative().nullable().optional(),
  duration: z.number().int().nonnegative().nullable().optional(),
  isActive: z.boolean().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
});

function sourceTelegramUrl(source: Record<string, unknown>): string | null {
  const references = source.provider === "direct"
    ? [source.originUrl, source.sourceReference]
    : [source.sourceReference];
  for (const reference of references) {
    if (typeof reference !== "string") continue;
    const url = telegramExternalUrl(reference);
    if (url) return url;
  }
  return null;
}

export function isUnresolvedBypassSource(source: Record<string, unknown>): boolean {
  return source.provider === "direct" &&
    typeof source.sourceReference === "string" &&
    isBypassResolverUrl(source.sourceReference) &&
    !requiresProviderPageResolution(source.sourceReference);
}

  function sourceQualityKey(source: Record<string, unknown>): string {
    return extractVideoQuality(
      typeof source.resolution === "string" ? source.resolution : undefined,
      typeof source.quality === "string" ? source.quality : undefined,
      typeof source.originalFilename === "string" ? source.originalFilename : undefined,
    ) || "unknown";
  }

  function sourceSiteKey(source: Record<string, unknown>): string {
    if (typeof source.label === "string") {
      const labelParts = source.label.split(/\s+-\s+/).map((part) => part.trim()).filter(Boolean);
      const labelSite = labelParts.at(-1)?.toLowerCase();
      if (labelSite && !/^(?:web[-.\s]?dl|bluray|bdrip|dvdrip|hdrip|hdtv|webrip)$/i.test(labelSite)) {
        return labelSite;
      }
    }
    if (typeof source.originUrl === "string") {
      try {
        return new URL(source.originUrl).hostname.toLowerCase().replace(/^www\./, "");
      } catch { /* fall through */ }
    }
    return "unknown";
  }

  function sourceLanguageCount(source: Record<string, unknown>): number {
    const languages = new Set<string>();
    if (Array.isArray(source.audioLanguages)) {
      for (const language of source.audioLanguages) {
        if (typeof language === "string" && language.trim()) languages.add(language.trim().toLowerCase());
      }
    }
    if (typeof source.language === "string" && source.language.trim()) {
      languages.add(source.language.trim().toLowerCase());
    }
    for (const language of extractLanguages(
      typeof source.originalFilename === "string" ? source.originalFilename : undefined,
      typeof source.label === "string" ? source.label : undefined,
    )) {
      languages.add(language.toLowerCase());
    }
    return languages.size;
  }

  function sourceLanguageKey(source: Record<string, unknown>): string {
    const languages = new Set<string>();
    if (Array.isArray(source.audioLanguages)) {
      for (const language of source.audioLanguages) {
        if (typeof language === "string" && language.trim()) languages.add(language.trim().toLowerCase());
      }
    }
    if (typeof source.language === "string" && source.language.trim()) {
      languages.add(source.language.trim().toLowerCase());
    }
    for (const language of extractLanguages(
      typeof source.originalFilename === "string" ? source.originalFilename : undefined,
      typeof source.label === "string" ? source.label : undefined,
    )) {
      languages.add(language.toLowerCase());
    }
    return [...languages].sort().join("+");
  }

  function sourceDedupKey(source: Record<string, unknown>): string {
    const container = typeof source.container === "string"
      ? source.container.toLowerCase()
      : typeof source.originalFilename === "string"
        ? source.originalFilename.split(".").pop()?.toLowerCase() || ""
        : "";
    const fileSize = typeof source.fileSize === "number" ? String(source.fileSize) : "unknown";
    return [
      sourceQualityKey(source),
      sourceSiteKey(source),
      sourceLanguageKey(source),
      fileSize,
      container,
    ].join("|");
  }

  function sourceStreamableScore(source: Record<string, unknown>): number {
    const ref = typeof source.sourceReference === "string" ? source.sourceReference : "";
    let host = "";
    try { host = new URL(ref).hostname.toLowerCase(); } catch { /* unknown */ }
    const directPlayHost =
      /^cdn\d*\.pixeldrain\./.test(host) ||
      host === "dl.dzhq-bypass.cv" ||
      host === "gofile.dzhq-bypass.cv" ||
      /\.r2\.dev$/.test(host) ||
      /\.workers\.dev$/.test(host);
    if (directPlayHost) {
      if (source.supportsStreaming === true || source.streamable === true) return 4;
      return 3;
    }
    if (source.streamable === true) return 2;
    if (source.streamable === false) return 0;
    if (source.supportsStreaming === true) return 2;
    if (source.supportsStreaming === false) return 0;
    return 1;
  }

  export function selectPreferredSources(sources: readonly Record<string, unknown>[]): Record<string, unknown>[] {
    const qualityGroups = new Map<string, Record<string, unknown>[]>();
    const siteCoverage = new Map<string, Set<string>>();
    for (const source of sources) {
      const quality = sourceQualityKey(source);
      const site = sourceSiteKey(source);
      const group = qualityGroups.get(quality) ?? [];
      group.push(source);
      qualityGroups.set(quality, group);
      const coverage = siteCoverage.get(site) ?? new Set<string>();
      coverage.add(quality);
      siteCoverage.set(site, coverage);
    }

    const selectedIds = new Set<string>();
    const selectedDedupKeys = new Set<string>();
    for (const group of qualityGroups.values()) {
      const siteRanks = new Map<string, { language: number; coverage: number; streamable: number; count: number }>();
      for (const source of group) {
        const site = sourceSiteKey(source);
        const rank = siteRanks.get(site) ?? { language: 0, coverage: 0, streamable: 0, count: 0 };
        rank.language = Math.max(rank.language, sourceLanguageCount(source));
        rank.coverage = siteCoverage.get(site)?.size ?? 0;
        rank.streamable = Math.max(rank.streamable, sourceStreamableScore(source));
        rank.count += 1;
        siteRanks.set(site, rank);
      }
      const rankValue = (rank: { language: number; coverage: number; streamable: number; count: number }) =>
        rank.language * 1_000_000 + rank.coverage * 10_000 + rank.streamable * 100 + rank.count;
      const bestValue = Math.max(...[...siteRanks.values()].map(rankValue));
      const bestSites = [...siteRanks.entries()]
        .filter(([, rank]) => rankValue(rank) === bestValue)
        .map(([site]) => site);
      for (const source of group) {
        if (!bestSites.includes(sourceSiteKey(source))) continue;
        const dedupKey = sourceDedupKey(source);
        if (selectedDedupKeys.has(dedupKey)) continue;
        selectedDedupKeys.add(dedupKey);
        selectedIds.add(String(source.id));
      }
    }
    return sources.filter((source) => selectedIds.has(String(source.id)) || source.provider === "torrent");
  }

function safeSource(source: Record<string, unknown>) {
  const torrentMagnet = typeof source.sourceReference === "string" &&
    isValidWebTorrentMagnet(source.sourceReference)
    ? source.sourceReference
    : null;
  const providerPageResolvable = source.provider === "direct" &&
    typeof source.sourceReference === "string" &&
    requiresProviderPageResolution(source.sourceReference);
  const unverifiedBypassPage = isUnresolvedBypassSource(source);
  const telegramStreamingEnabled = canStreamTelegramSource(source);
  const telegramUrl = sourceTelegramUrl(source);
  const isTelegramBotLink = source.provider === "direct" && telegramUrl !== null;
  const refreshableDirectSource = source.provider === "direct" &&
    !isTelegramBotLink &&
    canRefreshSourceReference(source);
  const supportsStreaming = unverifiedBypassPage
    ? false
    : source.provider === "torrent"
    ? false
    : source.provider === "telegram"
    ? telegramStreamingEnabled
    : providerPageResolvable
    ? true
    : isTelegramBotLink
    ? false
    : refreshableDirectSource
    ? true
    : typeof source.supportsStreaming === "boolean"
    ? source.supportsStreaming
    : null;
  const streamable = isTelegramBotLink
    ? false
    : source.provider === "torrent"
    ? false
    : unverifiedBypassPage
    ? false
    : refreshableDirectSource
    ? true
    : source.streamable === true
    ? true
    : source.streamable === false
    ? providerPageResolvable
    : source.provider === "telegram"
    ? telegramStreamingEnabled
    : null;
  return {
    id: source.id,
    provider: source.provider,
    sourceType: source.sourceType,
    label: source.label ?? null,
    originalFilename: source.originalFilename ?? null,
    quality: source.quality ?? null,
    resolution: source.resolution ?? null,
    language: source.language ?? null,
    audioLanguages: source.audioLanguages ?? [],
    subtitleLanguages: source.subtitleLanguages ?? [],
    format: source.format ?? null,
    container: source.container ?? null,
    mimeType: source.mimeType ?? null,
    fileSize: source.fileSize ?? null,
    duration: source.duration ?? null,
    isActive: source.isActive !== false,
    isAvailable: source.isAvailable !== false,
    supportsRange: source.supportsRange === true,
    supportsStreaming,
    streamable,
    torrentMagnet: source.provider === "torrent" ? torrentMagnet : null,
    originUrl: source.originUrl ?? null,
    expiresAt: source.expiresAt ?? null,
    telegramUrl,
  };
}

router.get("/media/by-tmdb/:tmdbId/:mediaType", async (req, res) => {
  const tmdbId = Number(req.params.tmdbId);
  const mediaType = typeof req.params.mediaType === "string" ? req.params.mediaType : "";
  if (!Number.isSafeInteger(tmdbId) || tmdbId <= 0 || !["movie", "tv", "anime"].includes(mediaType)) {
    res.status(400).json({ error: "Invalid TMDB media identifier." });
    return;
  }
  const media = await getMediaItemByTmdbId(tmdbId, mediaType);
  if (!media) {
    res.status(404).json({ error: "Media item not found." });
    return;
  }
  const sources = await getMediaSourcesByMediaId(String(media.id));

  function streamableScore(s: Record<string, unknown>): number {
    // Tier 1 — direct-play capable (confirmed CORS *, known video mime)
    // Pixeldrain CDN and dzhq-bypass serve CORS * and correct content-type natively.
    // These play directly in the browser without proxying through Heroku.
    const ref = typeof s.sourceReference === "string" ? s.sourceReference : "";
    const host = (() => { try { return new URL(ref).hostname.toLowerCase(); } catch { return ""; } })();
    const isDirectPlayHost =
      /^cdn\d*\.pixeldrain\./.test(host) ||
      host === "dl.dzhq-bypass.cv" ||
      host === "gofile.dzhq-bypass.cv" ||
      /\.r2\.dev$/.test(host) ||         // public R2 (not private .r2.cloudflarestorage.com)
      /\.workers\.dev$/.test(host);

    if (isDirectPlayHost) {
      if (s.supportsStreaming === true || s.streamable === true) return 4;
      return 3;
    }

    // Tier 2 — streamable via server proxy (R2 private, fuckingfast, etc.)
    if (s.streamable === true) return 2;
    if (s.streamable === false) return 0;
    if (s.supportsStreaming === true) return 2;
    if (s.supportsStreaming === false) return 0;
    return 1; // unknown — middle priority
  }

  res.json({
    media: { id: media.id, tmdbId: media.tmdbId, mediaType: media.mediaType, title: media.title },
    sources: selectPreferredSources(sources
      .filter((source) => source.isActive !== false)
      .filter((source) => !isUnresolvedBypassSource(source))
      .filter((source) =>
        (source.isAvailable !== false &&
          (!source.expiresAt || new Date(String(source.expiresAt)).getTime() > Date.now())) ||
        (source.provider === "direct" && canRefreshSourceReference(source)),
      )
    )
      .sort((a, b) => streamableScore(b) - streamableScore(a))
      .map(safeSource),
  });
});

const playbackHistorySchema = z.object({
  mediaId: z.string().trim().min(1).max(100),
  episodeId: z.string().trim().max(100).optional(),
  playbackPosition: z.number().finite().nonnegative().max(86400),
  duration: z.number().finite().nonnegative().max(86400),
  sourceId: z.string().trim().max(100).optional(),
  completed: z.boolean().optional(),
  seriesId: z.string().trim().max(100).optional(),
  seasonNumber: z.number().int().min(0).max(1000).optional(),
  episodeNumber: z.number().int().min(0).max(10000).optional(),
});

router.post("/playback/history", requireAuth, async (req: AuthenticatedRequest, res) => {
  const userId = String(req.authUser?.id || "");
  const parsed = playbackHistorySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid playback progress." });
    return;
  }
  if (parsed.data.duration > 0 && parsed.data.playbackPosition > parsed.data.duration) {
    res.status(400).json({ error: "Playback position exceeds duration." });
    return;
  }
  try {
    const record = await savePlaybackProgress({
      userId,
      mediaId: parsed.data.mediaId,
      episodeId: parsed.data.episodeId || "",
      playbackPosition: parsed.data.playbackPosition,
      duration: parsed.data.duration,
      sourceId: parsed.data.sourceId,
      completed: parsed.data.completed === true,
      seriesId: parsed.data.seriesId,
      seasonNumber: parsed.data.seasonNumber,
      episodeNumber: parsed.data.episodeNumber,
    });
    res.json(record);
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      res.status(409).json({ error: "Playback history duplicate." });
      return;
    }
    res.status(502).json({ error: "Could not save playback history." });
  }
});

router.get("/playback/history/:userId", requireAuth, async (req: AuthenticatedRequest, res) => {
  const userId = typeof req.params.userId === "string" ? req.params.userId : "";
  if (userId !== req.authUser?.id && req.authUser?.role !== "owner") {
    res.status(403).json({ error: "Cannot access another user's playback history." });
    return;
  }
  const mediaId = typeof req.query.mediaId === "string" ? req.query.mediaId : "";
  const episodeId = typeof req.query.episodeId === "string" ? req.query.episodeId : "";
  if (mediaId) {
    res.json(await getPlaybackHistory(userId, mediaId, episodeId));
    return;
  }
  const limit = typeof req.query.limit === "string" ? Number(req.query.limit) : 100;
  res.json(await getUserPlaybackHistory(userId, limit));
});

router.delete("/playback/history/:userId", requireAuth, async (req: AuthenticatedRequest, res) => {
  const userId = typeof req.params.userId === "string" ? req.params.userId : "";
  if (userId !== req.authUser?.id && req.authUser?.role !== "owner") {
    res.status(403).json({ error: "Cannot modify another user's playback history." });
    return;
  }
  const mediaId = typeof req.query.mediaId === "string" ? req.query.mediaId : "";
  if (!mediaId) {
    res.status(400).json({ error: "mediaId is required." });
    return;
  }
  const episodeId = typeof req.query.episodeId === "string" ? req.query.episodeId : "";
  res.json({ deleted: await deletePlaybackHistory(userId, mediaId, episodeId) });
});

import { probeDirectPlay } from "../lib/directPlay";

router.post("/media/:id/download", playbackLimiter, optionalAuth, async (req: AuthenticatedRequest, res) => {
  const mediaId = typeof req.params.id === "string" ? req.params.id : "";
  const sourceId = typeof req.body?.sourceId === "string" ? req.body.sourceId : "";
  if (!sourceId) {
    res.status(400).json({ error: "sourceId is required." });
    return;
  }
  if (!await getMediaItemById(mediaId)) {
    res.status(404).json({ error: "Media item not found." });
    return;
  }
  const source = await getMediaSourceById(sourceId);
  if (!source || String(source.mediaId) !== mediaId) {
    res.status(404).json({ error: "Authorized source not found for this media item." });
    return;
  }
  if (source.isActive === false || source.isAvailable === false ||
      (source.expiresAt && new Date(String(source.expiresAt)).getTime() <= Date.now())) {
    res.status(410).json({ error: "Source is disabled, unavailable, or expired." });
    return;
  }
  const reference = String(source.sourceReference);
  const telegramUrl = source.provider === "direct" ? sourceTelegramUrl(source) : null;
  if (telegramUrl) {
    res.json({ downloadUrl: telegramUrl, sourceId: String(source.id) });
    return;
  }
  if (
    (source.provider === "direct" && !new DirectMediaAdapter().canResolve(reference)) ||
    (source.provider === "telegram" && !new TelegramMediaAdapter().canResolve(reference)) ||
    (source.provider !== "direct" && source.provider !== "telegram")
  ) {
    res.status(422).json({ error: "This source cannot be downloaded." });
    return;
  }

  const ttlSeconds = getPlaybackSessionTtlSeconds();
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
  const userId = String(req.authUser?.id ?? "anonymous");
  const token = createPlaybackToken(mediaId, String(source.id), userId, ttlSeconds, "download");
  await createPlaybackSession({
    tokenHash: createHash("sha256").update(token).digest("hex"),
    userId,
    mediaId,
    sourceId: String(source.id),
    expiresAt,
  });
  const downloadUrl = source.provider === "telegram"
    ? `/api/telegram/stream/${encodeURIComponent(String(source.id))}?token=${encodeURIComponent(token)}&mediaId=${encodeURIComponent(mediaId)}&download=1`
    : `/api/playback/${encodeURIComponent(mediaId)}/stream/${encodeURIComponent(String(source.id))}?token=${encodeURIComponent(token)}&download=1`;
  res.json({ downloadUrl, expiresAt: expiresAt.toISOString(), sourceId: String(source.id) });
});

router.post("/media/:id/playback", playbackLimiter, optionalAuth, async (req: AuthenticatedRequest, res) => {
  const mediaId = typeof req.params.id === "string" ? req.params.id : "";
  let sourceId = typeof req.body?.sourceId === "string" ? req.body.sourceId : "";
  if (!sourceId) {
    res.status(400).json({ error: "sourceId is required." });
    return;
  }
  const media = await getMediaItemById(mediaId);
  if (!media) {
    res.status(404).json({ error: "Media item not found." });
    return;
  }
  let source = await getMediaSourceById(sourceId);
  if (!source || String(source.mediaId) !== mediaId) {
    res.status(404).json({ error: "Authorized source not found for this media item." });
    return;
  }
  if (
    source.supportsStreaming === false &&
    !(
      source.provider === "direct" &&
      new DirectMediaAdapter().canResolve(String(source.sourceReference))
    ) &&
    !(source.provider === "direct" && requiresProviderPageResolution(String(source.sourceReference))) &&
    !(source.provider === "direct" && canRefreshSourceReference(source)) &&
    !(source.provider === "telegram" && canStreamTelegramSource(source))
  ) {
    res.status(422).json({ error: "Source does not support streaming.", supportsStreaming: false });
    return;
  }

  let provider = String(source.provider);
  const requestedSourceId = sourceId;
  const requestedQualitySource = source;

  let reference = String(source.sourceReference);
  const adapter = findSourceAdapter(provider, reference);
  if (!adapter) {
    await recordPlaybackFailure({ mediaId, sourceId, category: "source_unavailable", safeMessage: "Unsupported provider or invalid source reference" });
    res.status(422).json({ error: "Unsupported provider or invalid source reference." });
    return;
  }

  const playbackController = new AbortController();
  const playbackTimeout = setTimeout(
    () => playbackController.abort(new Error("Playback source resolution timed out.")),
    PLAYBACK_RESOLUTION_TIMEOUT_MS,
  );
  const abortPlaybackOnRequestAbort = () => playbackController.abort(new Error("Playback request was aborted."));
  req.once("aborted", abortPlaybackOnRequestAbort);
  const playbackSignal = playbackController.signal;

  try {
    let result: Awaited<ReturnType<typeof adapter.validate>> | null = null;
    try {
      const resolved = await adapter.resolve(reference, String(source.quality || ""), {
        telegramFileId: typeof source.telegramFileId === "string" ? source.telegramFileId : undefined,
        fileSize: typeof source.fileSize === "number" ? source.fileSize : undefined,
        signal: playbackSignal,
      });

      result = await adapter.validate(resolved, playbackSignal);
    } catch (error) {
      if (playbackSignal.aborted) throw error;
      logger.warn(
        { err: error instanceof Error ? error.message : String(error), sourceId },
        "source resolution failed; attempting refresh",
      );
    }
    if (result?.status === "available") {
      await updateMediaSource(sourceId, {
        supportsStreaming: true,
        supportsRange: result.source.supportsRange,
        mimeType: result.source.mimeType ?? null,
        status: "available",
        lastCheckedAt: new Date(),
      });
    } else if (result?.status === "unsupported") {
      await updateMediaSource(sourceId, {
        supportsStreaming: false,
        status: "unsupported",
        lastCheckedAt: new Date(),
      });
    }

    // ── Auto-refresh expired/unavailable direct sources ───────────────────────
    // If the CDN link is dead and we have the original bypass page URL stored,
    // re-call the bypass API to get a fresh CDN link, then update the source in DB.
    const refreshReference = typeof source.originUrl === "string" && source.originUrl
      ? source.originUrl
      : provider === "direct" && requiresProviderPageResolution(reference)
      ? reference
      : null;
    if (
      (!result || (result.status !== "available" && result.status !== "unsupported")) &&
      provider === "direct" &&
      refreshReference
    ) {
      try {
        const refreshed = await bypassUrl(refreshReference, { force: true, signal: playbackSignal });
        if (refreshed.success && refreshed.links.length > 0) {
          const quality = extractVideoQuality(
            String(source.resolution || ""),
            String(source.quality || ""),
            String(source.originalFilename || ""),
          );
          const candidates = rankVideoQualityLinks(quality, refreshed.links);

          for (const candidate of candidates) {
            const candidateUrl = String((candidate as BypassLink).url);
            try {
              const freshResolved = await adapter.resolve(candidateUrl, String(source.quality || ""), {
                signal: playbackSignal,
              });
              const freshResult = await adapter.validate(freshResolved, playbackSignal);
              if (freshResult.status !== "available") continue;

              reference = candidateUrl;
              result = freshResult;
              const changes = {
                supportsStreaming: true,
                supportsRange: result.source.supportsRange,
                mimeType: result.source.mimeType ?? null,
                status: "available",
                isAvailable: true,
                lastCheckedAt: new Date(),
                expiresAt: parseCdnExpiresAt(reference) ?? null,
              };
              const referencePersisted = await persistRefreshedSourceReference(
                sourceId,
                reference,
                changes,
                updateMediaSource,
              );
              if (!referencePersisted) {
                logger.warn({ sourceId }, "refreshed source URL is already assigned to another source");
              }
              break;
            } catch (candidateError) {
              if (playbackSignal.aborted) throw candidateError;
              logger.warn(
                { err: candidateError instanceof Error ? candidateError.message : String(candidateError), sourceId },
                "refreshed source validation failed",
              );
            }
          }
        }
      } catch (refreshErr) {
        if (playbackSignal.aborted) throw refreshErr;
        console.warn(`[playback] auto-refresh failed for source ${sourceId}:`, (refreshErr as Error).message);
        // Fall through to return the original error
      }
    }

    if ((!result || result.status !== "available") && result?.status !== "unsupported") {
      await updateMediaSource(requestedSourceId, {
        status: result?.status || "expired",
        isAvailable: false,
        lastCheckedAt: new Date(),
      });
    }

    if (!result || result.status !== "available") {
      const candidates = (await getMediaSourcesByMediaId(mediaId))
        .filter((candidate) =>
          String(candidate.id) !== requestedSourceId &&
          sameVideoQuality(requestedQualitySource, candidate) &&
          candidate.isActive !== false &&
          candidate.isAvailable !== false &&
          candidate.supportsStreaming !== false &&
          (!candidate.expiresAt || new Date(String(candidate.expiresAt)).getTime() > Date.now()) &&
          // Skip sources whose signed CDN URL is provably expired — no point probing them
          !isCdnUrlExpired(String(candidate.sourceReference)))
        .sort((a, b) => {
          // Prefer streamable:true, then unknown (null/undefined), then streamable:false
          const scoreA = a.streamable === true ? 2 : a.streamable === false ? 0 : 1;
          const scoreB = b.streamable === true ? 2 : b.streamable === false ? 0 : 1;
          return scoreB - scoreA;
        })
        .slice(0, 20);

      // Probe candidates in parallel batches of 5 with a short per-candidate timeout
      // so a movie with many expired R2 signed URLs doesn't burn the full 22s budget.
      const BATCH = 5;
      const CANDIDATE_TIMEOUT_MS = 6000;
      let found = false;
      for (let i = 0; i < candidates.length && !found; i += BATCH) {
        if (playbackSignal.aborted) throw playbackSignal.reason;
        const batch = candidates.slice(i, i + BATCH);
        const batchResults = await Promise.allSettled(
          batch.map(async (candidate) => {
            if (playbackSignal.aborted) throw playbackSignal.reason;
            const candidateProvider = String(candidate.provider);
            const candidateReference = String(candidate.sourceReference);
            const candidateAdapter = findSourceAdapter(candidateProvider, candidateReference);
            if (!candidateAdapter) return null;
            const candidateSignal = AbortSignal.any([
              playbackSignal,
              AbortSignal.timeout(CANDIDATE_TIMEOUT_MS),
            ]);
            const candidateResolved = await candidateAdapter.resolve(candidateReference, String(candidate.quality || ""), {
              telegramFileId: typeof candidate.telegramFileId === "string" ? candidate.telegramFileId : undefined,
              fileSize: typeof candidate.fileSize === "number" ? candidate.fileSize : undefined,
              signal: candidateSignal,
            });
            const candidateResult = await candidateAdapter.validate(candidateResolved, candidateSignal);
            return { candidate, candidateResult };
          }),
        );

        for (const settled of batchResults) {
          if (found) break;
          if (settled.status === "rejected") continue;
          const val = settled.value;
          if (!val) continue;
          const { candidate, candidateResult } = val;
          if (candidateResult.status === "unauthorized") {
            result = candidateResult;
            break;
          }
          if (candidateResult.status === "unsupported") {
            updateMediaSource(String(candidate.id), {
              supportsStreaming: false,
              status: "unsupported",
              lastCheckedAt: new Date(),
            }).catch(() => {});
            continue;
          }
          if (candidateResult.status !== "available") {
            // Mark expired/unavailable so they're skipped next time
            updateMediaSource(String(candidate.id), {
              status: candidateResult.status || "expired",
              isAvailable: false,
              lastCheckedAt: new Date(),
            }).catch(() => {});
            continue;
          }
          updateMediaSource(String(candidate.id), {
            supportsStreaming: true,
            supportsRange: candidateResult.source.supportsRange,
            mimeType: candidateResult.source.mimeType ?? null,
            status: "available",
            lastCheckedAt: new Date(),
          }).catch(() => {});
          source = candidate;
          provider = String(candidate.provider);
          reference = String(candidate.sourceReference);
          sourceId = String(candidate.id);
          result = candidateResult;
          found = true;
        }
      }
    }

    if (!result || result.status !== "available") {
      const status = result?.status || "unavailable";
      const category = status === "unauthorized" ? "authorization" : status === "expired" ? "expired_session" : "source_unavailable";
      await recordPlaybackFailure({ mediaId, sourceId, category, safeMessage: status });
      if (status !== "unsupported") {
        await updateMediaSource(sourceId, {
          status,
          isAvailable: false,
          lastCheckedAt: new Date(),
        }).catch((error) => {
          logger.warn({ err: error instanceof Error ? error.message : String(error), sourceId }, "source status update failed");
        });
      }
      res.status(
        status === "expired"
          ? 410
          : status === "unauthorized"
          ? 403
          : status === "unsupported"
          ? 422
          : 502,
      ).json({
        error: typeof result?.source.metadata.streamingError === "string"
          ? result.source.metadata.streamingError
          : status,
        supportsStreaming: status === "unsupported" ? false : undefined,
      });
      return;
    }
    const ttlSeconds = getPlaybackSessionTtlSeconds();
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const userId = String(req.authUser?.id ?? "anonymous");
    const token = createPlaybackToken(mediaId, sourceId, userId, ttlSeconds);
    await createPlaybackSession({
      tokenHash: createHash("sha256").update(token).digest("hex"),
      userId,
      mediaId,
      sourceId,
      expiresAt,
    });

    // ── Direct-to-browser play probe ─────────────────────────────────────────
    // Expose an allowlisted CDN URL directly only when it permits this app origin;
    // otherwise the client uses the authorized same-origin playback route.
    let directPlay: {
      url: string;
      mimeType: string | null;
      supportsRange: boolean;
      contentLength: number | null;
    } | null = null;

    if (result.source.provider === "direct" && result.source.resolvedUrl) {
      const configuredOrigins = parseCorsOrigins(process.env.PUBLIC_APP_URL);
      const requestOrigin = req.get("origin");
      const appOrigin = requestOrigin && configuredOrigins.includes(requestOrigin)
        ? requestOrigin
        : configuredOrigins[0] || "";
      const probe = await probeDirectPlay(result.source.resolvedUrl, appOrigin, {
        timeoutMs: 2_000,
        signal: playbackSignal,
      }).catch(() => null);
      if (probe?.eligible) {
        directPlay = {
          url: probe.url,
          mimeType: probe.mimeType,
          supportsRange: probe.supportsRange,
          contentLength: probe.contentLength,
        };
      }
    }

    res.json({
      playbackToken: token,
      expiresAt: expiresAt.toISOString(),
      provider: result.source.provider,
      playbackType: result.source.playbackType,
      sourceId,
      supportsStreaming: true,
      streamUrl: result.source.provider === "telegram"
        ? `/api/telegram/stream/${encodeURIComponent(sourceId)}?token=${encodeURIComponent(token)}&mediaId=${encodeURIComponent(mediaId)}`
        : `/api/playback/${encodeURIComponent(mediaId)}/stream/${encodeURIComponent(sourceId)}?token=${encodeURIComponent(token)}`,
      // directPlay is set when the browser can fetch media bytes directly from the CDN.
      // The browser must fall back to streamUrl if directPlay fails at load time.
      directPlay,
      url: result.source.provider === "direct" ? null : undefined,
      // Normalize application/octet-stream to video/x-matroska for .mkv files
      // so the browser <video> element knows the codec without sniffing.
      mimeType: normalizeMimeType(directPlay?.mimeType ?? result.source.mimeType, source.container, source.originalFilename),
      supportsRange: directPlay?.supportsRange ?? result.source.supportsRange,
      metadata: {},
    });
  } catch (error) {
    if (playbackSignal.aborted) {
      if (!res.headersSent) res.status(504).json({ error: "Playback source resolution timed out. Please retry." });
      return;
    }
    const message = error instanceof Error ? error.message : "Source validation failed.";
    await recordPlaybackFailure({ mediaId, sourceId, category: "streaming", safeMessage: "Source validation failed" });
    res.status(422).json({ error: message });
  } finally {
    clearTimeout(playbackTimeout);
    req.off("aborted", abortPlaybackOnRequestAbort);
  }
});

router.post("/media/:id/refresh-links", refreshLinksLimiter, optionalAuth, async (req: AuthenticatedRequest, res) => {
  const mediaId = typeof req.params.id === "string" ? req.params.id : "";
  if (!mediaId) {
    res.status(400).json({ error: "Media item id is required." });
    return;
  }
  const media = await getMediaItemById(mediaId);
  if (!media) {
    res.status(404).json({ error: "Media item not found." });
    return;
  }
  const sources = await getMediaSourcesByMediaId(mediaId);
  const directSources = sources.filter((source) =>
    source.provider === "direct" &&
    (typeof source.originUrl === "string" || typeof source.sourceReference === "string")
  );
  const references = [...new Set(directSources
    .map((source) =>
      typeof source.originUrl === "string" && source.originUrl.trim()
        ? source.originUrl.trim()
        : typeof source.sourceReference === "string"
          ? source.sourceReference.trim()
          : ""
    )
    .filter(Boolean))];
  const adapter = new DirectMediaAdapter();
  let refreshed = 0;
  let resolved = 0;
  let failed = 0;
  const failures: Array<{ url: string; reason: string }> = [];

  for (const reference of references) {
    const matchedSources = directSources.filter((source) =>
      (typeof source.originUrl === "string" && source.originUrl.trim() === reference) ||
      (typeof source.sourceReference === "string" && source.sourceReference.trim() === reference)
    );
    const savedIds = new Set<string>();
    try {
      const bypassResult = await bypassUrl(reference, { force: true });
      if (!bypassResult.success || !bypassResult.links.length) {
        failed += 1;
        failures.push({
          url: reference,
          reason: "error" in bypassResult ? bypassResult.error : "No links returned.",
        });
      } else {
        const bypassResolution = await resolveBypassLinks(bypassResult.links, {
          bypass: (url) => bypassUrl(url, { force: true }),
          ensurePublic: (url) => assertPublicDestination(url),
          resolveDirect: async (url, quality) => {
            const source = await adapter.resolve(url, quality);
            return adapter.validate(source);
          },
          maxDepth: 5,
          maxUrls: 120,
        });
        const resolvedLinks = bypassResolution.resolved.map(({ link }) => link);
        const outcome = await saveResolvedSources({
          mediaId,
          originUrl: reference,
          links: resolvedLinks,
          resolved: bypassResolution.resolved,
          failedLinks: bypassResolution.failed,
          fileName: null,
          fileSizeHint: null,
          qualityHint: null,
          language: null,
          isSeries: media.mediaType === "tv",
        });
        for (const source of outcome.saved) {
          savedIds.add(String(source.id));
        }
        resolved += outcome.saved.length;
        refreshed += 1;
        if (bypassResolution.failed.length) {
          failed += bypassResolution.failed.length;
          failures.push(...bypassResolution.failed.slice(0, 10).map((item) => ({
            url: item.url,
            reason: item.reason,
          })));
        }
      }
    } catch (error) {
      failed += 1;
      failures.push({
        url: reference,
        reason: error instanceof Error ? error.message : "Could not refresh this link.",
      });
    }
    if (savedIds.size > 0) {
      await Promise.all(matchedSources
        .filter((source) => !savedIds.has(String(source.id)))
        .map((source) =>
          updateMediaSource(String(source.id), {
            isActive: false,
            isAvailable: false,
            status: "unavailable",
            isResolvedDdl: false,
          })
        ));
    }
  }
  try {
    await refreshMediaSources({ identifier: mediaId, force: true });
  } catch (error) {
    failures.push({
      url: "title-search",
      reason: error instanceof Error ? error.message : "Could not search all sites for this title.",
    });
  }
  res.json({ mediaId, references: references.length, refreshed, resolved, failed, failures: failures.slice(0, 20) });
});

router.get("/media/:mediaId/sources", async (req, res) => {
  const mediaId = typeof req.params.mediaId === "string" ? req.params.mediaId : "";
  if (!await getMediaItemById(mediaId)) {
    res.status(404).json({ error: "Media item not found." });
    return;
  }
  const sources = await getMediaSourcesByMediaId(mediaId);
  const now = Date.now();
  res.json({
    sources: selectPreferredSources(sources
      .filter((source) =>
        source.isActive !== false &&
        !isUnresolvedBypassSource(source) &&
        ((source.isAvailable !== false &&
          (!source.expiresAt || new Date(String(source.expiresAt)).getTime() > now)) ||
          (source.provider === "direct" && canRefreshSourceReference(source))),
      ))
      .map(safeSource),
  });
});

router.get("/media/:mediaId/torrent-sources", requireAuth, requireOwner, async (req, res) => {
  const mediaId = typeof req.params.mediaId === "string" ? req.params.mediaId : "";
  if (!await getMediaItemById(mediaId)) {
    res.status(404).json({ error: "Media item not found." });
    return;
  }
  const sources = await getMediaSourcesByMediaId(mediaId);
  res.json({
    sources: sources
      .filter((source) => source.provider === "torrent")
      .map(safeSource),
  });
});

router.get("/torrent-discovery", requireAuth, requireOwner, torrentDiscoveryLimiter, async (req, res) => {
  const query = typeof req.query.query === "string" ? req.query.query.trim() : "";
  if (query.length < 2 || query.length > 80) {
    res.status(400).json({ error: "Search titles must be between 2 and 80 characters." });
    return;
  }
  try {
    const result = await searchArchivePublicDomainTorrents(query);
    if (result.unavailableCount) {
      logger.warn({ unavailableCount: result.unavailableCount }, "some Archive.org items could not be verified");
    }
    res.json(result);
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : String(error) }, "public-domain torrent discovery failed");
    res.status(502).json({ error: "Internet Archive discovery is temporarily unavailable." });
  }
});

router.get("/playback/:mediaId/sources", async (req, res) => {
  const mediaId = typeof req.params.mediaId === "string" ? req.params.mediaId : "";
  const sources = await getMediaSourcesByMediaId(mediaId);
  res.json({
    sources: sources
      .filter((source) => source.isActive !== false)
      .filter((source) => !isUnresolvedBypassSource(source))
      .filter((source) =>
        (source.isAvailable !== false &&
          (!source.expiresAt || new Date(String(source.expiresAt)).getTime() > Date.now())) ||
        (source.provider === "direct" && canRefreshSourceReference(source)),
      )
      .map(safeSource),
  });
});

router.post("/media/:mediaId/sources", requireAuth, requireOwner, async (req: AuthenticatedRequest, res) => {
  const mediaId = typeof req.params.mediaId === "string" ? req.params.mediaId : "";
  const parsed = sourceCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid source data.", details: parsed.error.flatten() });
    return;
  }
  if (!await getMediaItemById(mediaId)) {
    res.status(404).json({ error: "Media item not found." });
    return;
  }
  const data = parsed.data;
  if (isCamOrTheaterPrint(data.label, data.originalFilename, data.quality)) {
    res.status(422).json({ error: "Cam and theatrical-print sources are not accepted." });
    return;
  }
  if (data.provider === "torrent") {
    if (data.sourceType !== "webtorrent" || !isValidWebTorrentMagnet(data.sourceReference)) {
      res.status(400).json({ error: "Provide a valid BitTorrent magnet link for browser playback." });
      return;
    }
  } else if (data.sourceType === "webtorrent") {
    res.status(400).json({ error: "WebTorrent source type requires the torrent provider." });
    return;
  } else if (data.provider === "telegram") {
    if (!new TelegramMediaAdapter().canResolve(data.sourceReference)) {
      res.status(400).json({ error: "Invalid Telegram source reference." });
      return;
    }
  } else {
    const adapter = new DirectMediaAdapter();
    if (!adapter.canResolve(data.sourceReference)) {
      res.status(400).json({ error: "Invalid direct HTTP/HTTPS source reference." });
      return;
    }
  }
  const existing = await findMediaSourceByReference(data.provider, data.sourceReference);
  if (existing) {
    res.status(409).json({ error: "Source reference already exists." });
    return;
  }
  const source = await createMediaSource({
    mediaId,
    provider: data.provider,
    sourceType: data.sourceType,
    sourceReference: data.sourceReference,
    label: data.label ?? null,
    originalFilename: data.originalFilename ?? null,
    quality: data.quality ?? null,
    resolution: data.resolution ?? null,
    language: data.language ?? null,
    audioLanguages: data.audioLanguages ?? [],
    subtitleLanguages: data.subtitleLanguages ?? [],
    format: data.format ?? null,
    container: data.container ?? null,
    mimeType: data.mimeType ?? null,
    fileSize: data.fileSize ?? null,
    duration: data.duration ?? null,
    isActive: data.isActive !== false,
    isAvailable: true,
    status: "unknown",
    supportsStreaming: data.provider === "torrent" ? false : undefined,
    supportsRange: false,
    expiresAt: data.expiresAt ? new Date(data.expiresAt) : null,
  });
  res.status(201).json({ source: safeSource(source || {}) });
});

router.get("/sources/:sourceId", requireAuth, async (req: AuthenticatedRequest, res) => {
  const sourceId = typeof req.params.sourceId === "string" ? req.params.sourceId : "";
  const source = await getMediaSourceById(sourceId);
  if (!source) {
    res.status(404).json({ error: "Source not found." });
    return;
  }
  if (req.authUser?.role !== "owner") {
    res.json({ source: safeSource(source) });
  } else {
    res.json({ source });
  }
});

router.patch("/sources/:sourceId", requireAuth, requireOwner, async (req, res) => {
  const sourceId = typeof req.params.sourceId === "string" ? req.params.sourceId : "";
  const parsed = z.object({
    label: z.string().trim().max(100).nullable().optional(),
    originalFilename: z.string().trim().max(500).nullable().optional(),
    quality: z.string().trim().max(50).nullable().optional(),
    resolution: z.string().trim().max(20).nullable().optional(),
    language: z.string().trim().max(20).nullable().optional(),
    audioLanguages: z.array(z.string().trim().max(20)).optional(),
    subtitleLanguages: z.array(z.string().trim().max(20)).optional(),
    format: z.string().trim().max(50).nullable().optional(),
    container: z.string().trim().max(50).nullable().optional(),
    mimeType: z.string().trim().max(100).nullable().optional(),
    fileSize: z.number().int().nonnegative().nullable().optional(),
    duration: z.number().int().nonnegative().nullable().optional(),
    isActive: z.boolean().optional(),
    expiresAt: z.string().datetime().nullable().optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid source update." });
    return;
  }
  const existingSource = await getMediaSourceById(sourceId);
  if (!existingSource) {
    res.status(404).json({ error: "Source not found." });
    return;
  }
  const releaseMetadata = [
    parsed.data.label !== undefined ? parsed.data.label : existingSource.label,
    parsed.data.originalFilename !== undefined
      ? parsed.data.originalFilename
      : existingSource.originalFilename,
    parsed.data.quality !== undefined ? parsed.data.quality : existingSource.quality,
  ];
  if (isCamOrTheaterPrint(...releaseMetadata)) {
    res.status(422).json({ error: "Cam and theatrical-print sources are not accepted." });
    return;
  }
  const changes: Record<string, unknown> = { ...parsed.data };
  if (parsed.data.expiresAt !== undefined) {
    changes.expiresAt = parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : null;
  }
  const source = await updateMediaSource(sourceId, changes);
  if (!source) res.status(404).json({ error: "Source not found." });
  else res.json({ source });
});

router.delete("/sources/:sourceId", requireAuth, requireOwner, async (req, res) => {
  const sourceId = typeof req.params.sourceId === "string" ? req.params.sourceId : "";
  res.json({ deleted: await deleteMediaSource(sourceId) });
});

router.post("/sources/:sourceId/check", requireAuth, requireOwner, async (req, res) => {
  const sourceId = typeof req.params.sourceId === "string" ? req.params.sourceId : "";
  const source = await getMediaSourceById(sourceId);
  if (!source) {
    res.status(404).json({ error: "Source not found." });
    return;
  }
  if (source.provider === "torrent") {
    res.status(422).json({ error: "Torrent sources are streamed directly by the browser." });
    return;
  }
  const provider = String(source.provider);
  const adapter = provider === "telegram" ? new TelegramMediaAdapter() : new DirectMediaAdapter();
  try {
    const resolved = await adapter.resolve(String(source.sourceReference), String(source.quality || ""), {
      telegramFileId: typeof source.telegramFileId === "string" ? source.telegramFileId : undefined,
      fileSize: typeof source.fileSize === "number" ? source.fileSize : undefined,
    });
    const checked = await adapter.validate(resolved);
    const health = await updateSourceHealth(sourceId, {
      status: checked.status,
      supportsRange: checked.source.supportsRange,
      supportsStreaming: checked.status === "available"
        ? true
        : checked.status === "unsupported"
        ? false
        : undefined,
      mimeType: checked.source.mimeType,
      expiresAt: checked.source.expiresAt,
    });
    res.json({ status: checked.status, source: health });
  } catch (error) {
    const health = await updateSourceHealth(sourceId, { status: "unavailable" });
    res.status(502).json({
      error: error instanceof Error ? error.message : "Source check failed.",
      source: health,
    });
  }
});

router.get("/sources/:sourceId/status", requireAuth, requireOwner, async (req, res) => {
  const sourceId = typeof req.params.sourceId === "string" ? req.params.sourceId : "";
  const source = await getMediaSourceById(sourceId);
  if (!source) res.status(404).json({ error: "Source not found." });
  else res.json({ status: source.status || "unknown", source: safeSource(source) });
});

router.get("/sources/:id/health", requireAuth, requireOwner, (_req, res) => {
  res.status(404).json({ error: "Source health lookup requires a persisted media source." });
});

export default router;
