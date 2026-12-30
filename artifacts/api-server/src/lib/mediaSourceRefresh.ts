/**
 * Shared source-saving and on-demand DDL refresh logic.
 *
 * saveResolvedSources is the single implementation behind both catalog ingestion
 * (POST /api/bot/ingest) and the media refresh endpoints
 * (POST /api/owner/media/:id/refresh-sources, POST /api/bot/refresh-sources):
 * every path validates links through DirectMediaAdapter + resolveBypassLinks and
 * persists mediaSource documents identically.
 */

import { createHash } from "node:crypto";
import { bypassUrl, type BypassLink } from "./bypassClient";
import { resolveBypassLinks, type ResolvedBypassLink } from "./bypassResolution";
import { searchInlineFirst } from "./sourceSearch";
import {
  assertPublicDestination,
  DirectMediaAdapter,
  requiresProviderPageResolution,
} from "./sourceAdapters";
import { parseCdnExpiresAt, isCdnUrlExpired } from "./cdnExpiry";
import {
  extractVideoContainer,
  extractVideoQuality,
  isCamOrTheaterPrint,
  parseReportedFileSize,
} from "./sourceMetadata";
import { persistRefreshedSourceReference } from "./sourceReferenceUpdate";
import { createPlaybackToken, getPlaybackSessionTtlSeconds } from "./playbackToken";
import {
  createMediaSource,
  createPlaybackSession,
  findDuplicateMediaSource,
  findMediaSourceByReference,
  getMediaItemById,
  getMediaItemByTmdbId,
  getMediaSourcesByMediaId,
  updateMediaSource,
} from "@workspace/db/mongo";
import { logger } from "./logger";

export class MediaSourceRefreshError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = "MediaSourceRefreshError";
  }
}

export interface SavedSourceEntry {
  id: unknown;
  url: string;
  quality?: string | null;
  resolution?: string | null;
  container?: string | null;
  originalFilename?: string | null;
  fileSize?: number | null;
  supportsStreaming: boolean | null;
  playbackToken?: string;
  streamUrl?: string;
  duplicate?: boolean;
}

export interface SkippedSourceEntry {
  url: string;
  reason: string;
}

export interface SaveResolvedSourcesInput {
  mediaId: string;
  originUrl: string;
  links: BypassLink[];
  resolved: ResolvedBypassLink[];
  failedLinks?: SkippedSourceEntry[];
  fileName?: string | null;
  fileSizeHint?: string | null;
  qualityHint?: string | null;
  language?: string | null;
  isSeries: boolean;
}

export function sourceReferenceForResolvedLink(originUrl: string, link: BypassLink): string {
  if (requiresProviderPageResolution(originUrl)) return originUrl;
  return link.resolverPageUrl || link.url;
}

export function resolveSourceFileSize(
  linkSize: string | undefined,
  fileSizeHint: string | null | undefined,
  validatedSize: unknown,
): number | null {
  const reportedSize = parseReportedFileSize(linkSize) ??
    parseReportedFileSize(fileSizeHint ?? undefined);
  if (reportedSize) return reportedSize;
  return typeof validatedSize === "number" &&
    Number.isSafeInteger(validatedSize) &&
    validatedSize > 0
    ? validatedSize
    : null;
}

export function sourceBelongsToMedia(source: Record<string, unknown>, mediaId: string): boolean {
  return String(source.mediaId ?? "") === mediaId;
}

async function mapWithConcurrency<T, R>(
  values: readonly T[],
  limit: number,
  operation: (value: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, limit), values.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = nextIndex++;
      if (index >= values.length) return;
      results[index] = await operation(values[index]);
    }
  }));
  return results;
}

async function createSourceStreamUrl(mediaId: string, sourceId: string) {
  const ttlSeconds = getPlaybackSessionTtlSeconds();
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
  const token = createPlaybackToken(mediaId, sourceId, "anonymous", ttlSeconds);
  await createPlaybackSession({
    tokenHash: createHash("sha256").update(token).digest("hex"),
    userId: "anonymous",
    mediaId,
    sourceId,
    expiresAt,
  });
  return {
    playbackToken: token,
    streamUrl: `/api/playback/${encodeURIComponent(mediaId)}/stream/${encodeURIComponent(sourceId)}?token=${encodeURIComponent(token)}`,
  };
}

/**
 * Persist validated direct links as mediaSources under an existing media item,
 * updating duplicates instead of re-inserting them.
 */
export async function saveResolvedSources({
  mediaId,
  originUrl,
  links,
  resolved,
  failedLinks = [],
  fileName = null,
  fileSizeHint = null,
  qualityHint = null,
  language = null,
  isSeries,
}: SaveResolvedSourcesInput): Promise<{
  saved: SavedSourceEntry[];
  skipped: SkippedSourceEntry[];
}> {
  const adapter = new DirectMediaAdapter();
  const savedSources: SavedSourceEntry[] = [];
  const skippedSources: SkippedSourceEntry[] = failedLinks;
  const resolvedSourcesByUrl = new Map(resolved.map(({ link, validation }) => [
    link.url,
    { source: validation.source, status: validation.status },
  ]));

  for (const link of links) {
    if (!adapter.canResolve(link.url)) {
      skippedSources.push({ url: link.url, reason: "not a valid public HTTP(S) URL" });
      continue;
    }

    if (isCamOrTheaterPrint(
      link.url,
      link.fileName,
      link.name,
      link.quality,
      fileName,
      qualityHint,
    )) {
      skippedSources.push({ url: link.url, reason: "Cam and theatrical-print sources are not accepted." });
      continue;
    }

    const checked = resolvedSourcesByUrl.get(link.url);
    if (!checked) {
      skippedSources.push({ url: link.url, reason: "Direct media validation result is missing." });
      continue;
    }

    const sourceReference = sourceReferenceForResolvedLink(originUrl, link);
    const existing = await findMediaSourceByReference("direct", sourceReference);
    if (existing && !sourceBelongsToMedia(existing, mediaId)) {
      skippedSources.push({
        url: link.url,
        reason: "Source reference is already assigned to another media item.",
      });
      continue;
    }
    const resolution = extractVideoQuality(link.quality, link.fileName, link.name, fileName ?? undefined);
    const qualityLabel = link.quality || resolution || qualityHint || null;
    const fileSize = resolveSourceFileSize(
      link.size,
      fileSizeHint,
      checked.source.metadata.fileSize,
    );
    const originalFilename = link.fileName ||
      (link.name && extractVideoContainer(link.name) ? link.name : undefined) ||
      (fileName && extractVideoContainer(fileName) ? fileName : undefined) ||
      null;
    const container = extractVideoContainer(originalFilename ?? undefined, link.name);
    const streamCheck = {
      status: checked.status,
      supportsStreaming: checked.status === "available",
      mimeType: checked.source.mimeType ?? null,
      supportsRange: checked.source.supportsRange,
    };

    if (existing) {
      const changes: Record<string, unknown> = {};
      changes.isActive = true;
      changes.isAvailable = true;
      changes.isResolvedDdl = true;
      if (!existing.originUrl && originUrl) changes.originUrl = originUrl;
      if (qualityLabel && existing.quality !== qualityLabel) changes.quality = qualityLabel;
      if (resolution && existing.resolution !== resolution) changes.resolution = resolution;
      if (fileSize && Number(existing.fileSize) !== fileSize) changes.fileSize = fileSize;
      if (container && existing.container !== container) changes.container = container;
      if (originalFilename && existing.originalFilename !== originalFilename) changes.originalFilename = originalFilename;
      if (!existing.label && link.name) changes.label = link.name;
      if (streamCheck.supportsStreaming !== null) {
        changes.supportsStreaming = streamCheck.supportsStreaming;
        changes.status = streamCheck.status;
        changes.supportsRange = streamCheck.supportsRange;
        if (streamCheck.supportsStreaming) {
          changes.isAvailable = true;
          // Set real expiry for signed URLs instead of null so the player knows when to skip them
          changes.expiresAt = parseCdnExpiresAt(sourceReference) ?? null;
        }
      }
      if (streamCheck.mimeType) changes.mimeType = streamCheck.mimeType;
      if (Object.keys(changes).length) await updateMediaSource(String(existing.id), changes);
      const stream = streamCheck.supportsStreaming
        ? await createSourceStreamUrl(mediaId, String(existing.id)).catch(() => null)
        : null;
      skippedSources.push({ url: link.url, reason: "already saved" });
      savedSources.push({
        id: existing.id,
        url: sourceReference,
        supportsStreaming: streamCheck.supportsStreaming,
        ...(stream ?? {}),
        duplicate: true,
      });
      continue;
    }

    const equivalent = await findDuplicateMediaSource({
      mediaId,
      provider: "direct",
      quality: qualityLabel,
      resolution,
      language: language ?? null,
      fileSize,
      container,
      originalFilename,
      isSeries,
    });
    if (equivalent) {
      if (streamCheck.supportsStreaming === true) {
        const referencePersisted = await persistRefreshedSourceReference(
          String(equivalent.id),
          sourceReference,
          {
            originUrl: equivalent.originUrl || originUrl,
            isActive: true,
            isAvailable: true,
            isResolvedDdl: true,
            supportsStreaming: streamCheck.supportsStreaming,
            supportsRange: streamCheck.supportsRange,
            mimeType: streamCheck.mimeType,
            status: streamCheck.status,
            expiresAt: parseCdnExpiresAt(sourceReference) ?? null,
            lastCheckedAt: new Date(),
          },
          updateMediaSource,
        );
        if (!referencePersisted) {
          logger.warn({ sourceId: equivalent.id }, "refreshed source URL is already assigned to another source");
        }
      }
      skippedSources.push({ url: link.url, reason: "matching media metadata already indexed" });
      savedSources.push({
        id: equivalent.id,
        url: sourceReference,
        supportsStreaming: (equivalent.supportsStreaming as boolean | null) ?? null,
        duplicate: true,
      });
      continue;
    }

    try {
      const source = await createMediaSource({
        mediaId,
        provider: "direct",
        sourceType: "direct_https",
        sourceReference,
        originUrl,
        label: link.name ?? qualityLabel ?? null,
        quality: qualityLabel,
        resolution,
        language: language ?? null,
        container,
        originalFilename,
        mimeType: streamCheck.mimeType,
        fileSize,
        duration: null,
        isActive: true,
        isAvailable: true,
        status: streamCheck.status,
        supportsRange: streamCheck.supportsRange,
        supportsStreaming: streamCheck.supportsStreaming,
        expiresAt: parseCdnExpiresAt(sourceReference),
        audioLanguages: [],
        subtitleLanguages: [],
        format: null,
      });
      if (source) {
        const stream = streamCheck.supportsStreaming
          ? await createSourceStreamUrl(mediaId, String(source.id)).catch(() => null)
          : null;
        savedSources.push({
          id: source.id,
          url: sourceReference,
          quality: qualityLabel,
          resolution,
          container,
          originalFilename,
          fileSize,
          supportsStreaming: streamCheck.supportsStreaming,
          ...(stream ?? {}),
        });
      }
    } catch (err) {
      skippedSources.push({ url: link.url, reason: err instanceof Error ? err.message : "db error" });
    }
  }

  return { saved: savedSources, skipped: skippedSources };
}

async function resolveMediaItem({
  mediaId,
  tmdbId,
  identifier,
}: {
  mediaId?: string;
  tmdbId?: number;
  identifier?: string;
}): Promise<Record<string, unknown> | null> {
  if (mediaId) return getMediaItemById(mediaId);
  if (tmdbId) {
    return (await getMediaItemByTmdbId(tmdbId, "movie")) ||
      (await getMediaItemByTmdbId(tmdbId, "tv"));
  }
  if (!identifier) return null;
  const byId = await getMediaItemById(identifier);
  if (byId) return byId;
  if (/^\d+$/.test(identifier)) {
    const numericTmdbId = Number(identifier);
    return (await getMediaItemByTmdbId(numericTmdbId, "movie")) ||
      (await getMediaItemByTmdbId(numericTmdbId, "tv"));
  }
  return null;
}

export interface RefreshMediaSourcesInput {
  mediaId?: string;
  tmdbId?: number;
  identifier?: string;
  force?: boolean;
}

export interface RefreshMediaSourcesResult {
  media: {
    id: string;
    tmdbId: number | null;
    mediaType: string | null;
    title: string | null;
    releaseYear: number | null;
  };
  added: number;
  skipped: number;
  failed: number;
  sources: SavedSourceEntry[];
  skippedSources: SkippedSourceEntry[];
  failedReasons: SkippedSourceEntry[];
  pages: Array<{ site: string | null; pageUrl: string; resolved: number; failed: number }>;
}

/**
 * Re-fetch fresh DDL links for a catalog item that already exists:
 * search FZBypass by the stored title/year, validate every candidate link with
 * the same DirectMediaAdapter + resolveBypassLinks pipeline the ingest endpoint
 * uses, then save the resolved links under the existing media item.
 */
export async function refreshMediaSources({
  mediaId,
  tmdbId,
  identifier,
  force = false,
}: RefreshMediaSourcesInput): Promise<RefreshMediaSourcesResult> {
  const mediaItem = await resolveMediaItem({ mediaId, tmdbId, identifier });
  if (!mediaItem?.id) {
    throw new MediaSourceRefreshError(404, "No catalog media item matches the supplied mediaId or tmdbId.");
  }

  const mediaIdValue = String(mediaItem.id);
  const title = typeof mediaItem.title === "string" ? mediaItem.title : "";
  if (!title) {
    throw new MediaSourceRefreshError(422, "This media item has no stored title to search for DDL sources.");
  }
  const releaseYear = Number(mediaItem.releaseYear) || undefined;
  const isSeries = mediaItem.mediaType === "tv";

  const searchResult = await searchInlineFirst(title, releaseYear);
  const pagesFound = searchResult.pages;
  if (!pagesFound.length) {
    if (searchResult.source === "none") {
      throw new MediaSourceRefreshError(
        503,
        "No built-in sources matched, and FZBYPASS_API_URL / FZBYPASS_API_KEY are not configured.",
      );
    }
    throw new MediaSourceRefreshError(422, "FZBypass search found no DDL pages for this title.");
  }

  const adapter = new DirectMediaAdapter();
  const sources: SavedSourceEntry[] = [];
  const skippedSources: SkippedSourceEntry[] = [];
  const failedReasons: SkippedSourceEntry[] = [];
  const pages: RefreshMediaSourcesResult["pages"] = [];
  let added = 0;
  let skipped = 0;
  let failed = 0;

  const resolvedPages = await mapWithConcurrency(pagesFound, 2, async (page) => {
    const pageUrl = typeof page.page_url === "string" ? page.page_url : "";
    if (!pageUrl || !adapter.canResolve(pageUrl)) {
      return {
        page,
        pageUrl,
        error: typeof page.error === "string" && page.error
          ? page.error
          : "FZBypass returned an invalid page URL.",
      };
    }
    try {
      const links = Array.isArray(page.links)
        ? page.links.filter((url): url is string => typeof url === "string" && url.length > 0)
        : [];
      const labels = new Map<string, string>(
        (Array.isArray(page.link_labels) ? page.link_labels : [])
          .filter((entry): entry is { url: string; label: string } =>
            Boolean(entry) && typeof entry.url === "string" && typeof entry.label === "string")
          .map((entry) => [entry.url, entry.label]),
      );
      const initialLinks: BypassLink[] = page.ok && links.length
        ? links.map((url) => ({ url, name: labels.get(url) }))
        : [{ url: pageUrl, name: typeof page.title === "string" ? page.title : undefined }];
      const bypassResolution = await resolveBypassLinks(initialLinks, {
        bypass: (candidateUrl) => bypassUrl(candidateUrl, { force }),
        ensurePublic: (candidateUrl) => assertPublicDestination(candidateUrl),
        resolveDirect: async (candidateUrl, candidateQuality) => {
          const source = await adapter.resolve(candidateUrl, candidateQuality);
          return adapter.validate(source);
        },
      });
      return { page, pageUrl, bypassResolution };
    } catch (error) {
      return {
        page,
        pageUrl,
        error: error instanceof Error ? error.message : "Page resolution failed.",
      };
    }
  });

  for (const result of resolvedPages) {
    const { page, pageUrl } = result;
    const site = typeof page.site === "string" ? page.site : null;
    if ("error" in result) {
      const reason = result.error ?? "Page resolution failed.";
      failed += 1;
      failedReasons.push({ url: pageUrl, reason });
      pages.push({ site, pageUrl, resolved: 0, failed: 1 });
      logger.warn({ site, pageUrl, error: reason }, "Source refresh page failed.");
      continue;
    }

    const resolvedLinks = result.bypassResolution.resolved.map(({ link }) => link);
    let pageFailed = result.bypassResolution.failed.length;
    try {
      const outcome = await saveResolvedSources({
        mediaId: mediaIdValue,
        originUrl: pageUrl,
        links: resolvedLinks,
        resolved: result.bypassResolution.resolved,
        failedLinks: result.bypassResolution.failed,
        fileName: typeof page.title === "string" ? page.title : null,
        fileSizeHint: null,
        qualityHint: null,
        language: null,
        isSeries,
      });
      added += outcome.saved.filter((source) => !source.duplicate).length;
      skipped += outcome.skipped.length;
      sources.push(...outcome.saved);
      skippedSources.push(...outcome.skipped);
    } catch (error) {
      failed += 1;
      pageFailed += 1;
      const reason = error instanceof Error ? error.message : "Could not save resolved sources.";
      failedReasons.push({ url: pageUrl, reason });
      logger.error({ site, pageUrl, error }, "Could not save sources from resolved page.");
    }
    failed += result.bypassResolution.failed.length;
    failedReasons.push(...result.bypassResolution.failed);
    pages.push({
      site,
      pageUrl,
      resolved: resolvedLinks.length,
      failed: pageFailed,
    });
  }

  // ── Mark signed-URL sources that are provably expired ──────────────────────
  // After a refresh pass, go through the existing sources for this media item
  // and mark any with provably-expired signed URLs (R2 X-Amz-Expires) so the
  // playback endpoint stops wasting time probing them.
  try {
    const existingSources = await getMediaSourcesByMediaId(mediaIdValue);
    const expiredSources = existingSources.filter((source) =>
      source.status !== "expired" &&
      source.isAvailable !== false &&
      typeof source.sourceReference === "string" &&
      isCdnUrlExpired(source.sourceReference),
    );
    const expireResults = await Promise.allSettled(expiredSources.map((source) =>
      updateMediaSource(String(source.id), {
        status: "expired",
        isAvailable: false,
        lastCheckedAt: new Date(),
      }),
    ));
    expireResults.forEach((result, index) => {
      if (result.status === "fulfilled" && result.value) {
        skipped += 1;
        return;
      }
      failed += 1;
      const source = expiredSources[index];
      const reason = result.status === "rejected"
        ? result.reason instanceof Error ? result.reason.message : "Could not mark expired source."
        : "Expired source could not be updated.";
      failedReasons.push({ url: String(source.sourceReference), reason });
      logger.warn({ sourceId: source.id, error: reason }, "Could not mark expired source.");
    });
  } catch (error) {
    failed += 1;
    const reason = error instanceof Error ? error.message : "Could not check for expired sources.";
    failedReasons.push({ url: "", reason });
    logger.warn({ mediaId: mediaIdValue, error }, "Could not check expired media sources.");
  }

  return {
    media: {
      id: mediaIdValue,
      tmdbId: Number(mediaItem.tmdbId) || null,
      mediaType: typeof mediaItem.mediaType === "string" ? mediaItem.mediaType : null,
      title,
      releaseYear: Number(mediaItem.releaseYear) || null,
    },
    added,
    skipped,
    failed,
    sources,
    skippedSources,
    failedReasons: failedReasons.slice(0, 50),
    pages,
  };
}
