import { Router, type IRouter, type Request, type Response as ExpressResponse } from "express";
import { createHash } from "node:crypto";
import { optionalAuth, type AuthenticatedRequest } from "../lib/auth";
import { verifyPlaybackToken } from "../lib/playbackToken";
import { getPlaybackSession, getMediaSourceById, updateMediaSource } from "@workspace/db/mongo";
import {
  assertPublicDestination,
  fetchPinnedPublicUrl,
  requiresProviderPageResolution,
  resolveProviderPage,
} from "../lib/sourceAdapters";
import { extractVideoQuality, rankVideoQualityLinks } from "../lib/sourceMetadata";
import {
  canRefreshSourceReference,
  isDefinitiveSourceFailureStatus,
  isTransientSourceFailureStatus,
  persistRefreshedSourceReference,
} from "../lib/sourceReferenceUpdate";
import { logger } from "../lib/logger";
import { bypassUrl } from "../lib/bypassClient";
import { parseByteRange } from "../lib/httpRange";
import { createRateLimiter } from "../lib/rateLimit";
import { parseCdnExpiresAt } from "../lib/cdnExpiry";
import { normalizeMimeType } from "../lib/sourceMimeType";
import {
  abortOnStreamClientDisconnect,
  reserveStreamSlot,
  releaseStreamSlot,
} from "../lib/streamLimiter";

const router: IRouter = Router();
const STREAM_STARTUP_TIMEOUT_MS = Math.min(
  Math.max(Number(process.env.STREAM_STARTUP_TIMEOUT_MS) || 20_000, 1_000),
  25_000,
);
const STREAM_HEAD_PROBE_TIMEOUT_MS = 5_000;
const streamLimiter = createRateLimiter({
  windowMs: Number(process.env.STREAM_RATE_WINDOW_MS || 10 * 60 * 1000),
  limit: Number(process.env.STREAM_RATE_LIMIT || 120),
  name: "direct-stream",
});

function looksLikeProviderError(body: Uint8Array): boolean {
  const prefix = Buffer.from(body.subarray(0, 512)).toString("utf8").replace(/^\uFEFF/, "").trimStart().toLowerCase();
  return /^<!doctype\s+html|^<html\b|^\{\s*["'](?:error|message|success)["']\s*:/.test(prefix);
}

function waitForDrainOrClose(res: ExpressResponse): Promise<void> {
  if (res.destroyed || res.writableEnded) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      res.off("drain", finish);
      res.off("close", finish);
      res.off("error", finish);
      resolve();
    };
    res.once("drain", finish);
    res.once("close", finish);
    res.once("error", finish);
  });
}

function downloadFilename(label: unknown, sourceId: string, contentType: string, source?: Record<string, unknown>): string {
  // Prefer the stored original filename — it carries the real video extension.
  const storedFilename = typeof source?.originalFilename === "string" && source.originalFilename
    ? source.originalFilename
    : null;
  if (storedFilename && /\.[a-z0-9]{2,8}$/i.test(storedFilename)) {
    return storedFilename
      .replace(/[^\w .()-]+/g, "_")
      .trim()
      .slice(0, 200) || `movi4u-${sourceId}.mkv`;
  }

  const base = String(label || `movi4u-${sourceId}`)
    .replace(/[^\w .()-]+/g, "_")
    .trim()
    .slice(0, 120) || `movi4u-${sourceId}`;
  if (/\.[a-z0-9]{2,8}$/i.test(base)) return base;

  // Try the stored container field first
  const storedContainer = typeof source?.container === "string" ? source.container.toLowerCase().trim() : "";
  const containerExtension: Record<string, string> = {
    mkv: "mkv", matroska: "mkv", mp4: "mp4", avi: "avi",
    webm: "webm", mov: "mov", wmv: "wmv", mpeg: "mpeg", mpg: "mpeg",
  };
  if (storedContainer && containerExtension[storedContainer]) {
    return `${base}.${containerExtension[storedContainer]}`;
  }

  // Fall back to the live content-type from the CDN.
  // Note: R2/CDN storage often returns application/octet-stream even for video
  // files, so we prefer mkv as the default for octet-stream (most indexed content
  // is .mkv).
  const extension = ({
    "video/mp4": "mp4",
    "video/webm": "webm",
    "video/x-matroska": "mkv",
    "video/matroska": "mkv",
    "video/quicktime": "mov",
    "video/x-msvideo": "avi",
    "video/mpeg": "mpeg",
    // R2/CDN storage returns this for virtually all video files
    "application/octet-stream": "mkv",
  } as Record<string, string>)[contentType] ?? "mkv";
  return `${base}.${extension}`;
}

export function streamContentDisposition(
  sourceId: string,
  contentType: string,
  source: Record<string, unknown>,
  download: boolean,
): string {
  const fileName = downloadFilename(source.label, sourceId, contentType, source);
  return `${download ? "attachment" : "inline"}; filename="${fileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

function canRefreshSource(source: Record<string, unknown>): boolean {
  return canRefreshSourceReference(source);
}

function needsSourceRefresh(response: globalThis.Response): boolean {
  return isDefinitiveSourceFailureStatus(response.status) ||
    isTransientSourceFailureStatus(response.status) ||
    /text\/html|application\/json/i.test(response.headers.get("content-type") || "");
}

function responseIsMedia(response: globalThis.Response): boolean {
  return (response.ok || response.status === 206) &&
    !/text\/html|application\/json/i.test(response.headers.get("content-type") || "");
}

function isIncompleteResponse(source: Record<string, unknown>, response: globalThis.Response): boolean {
  const rangeSize = response.headers.get("content-range")?.match(/\/(\d+)$/)?.[1];
  const length = response.headers.get("content-length");
  const size = rangeSize ? Number(rangeSize) : length ? Number(length) : NaN;
  const expectedSize = Number(source.fileSize);
  return Number.isFinite(expectedSize) && expectedSize > 1024 * 1024 &&
    Number.isFinite(size) && size < expectedSize / 100;
}

async function resolveSourceCandidatesFromBypass(
  source: Record<string, unknown>,
  rejectedUrl: string,
  signal: AbortSignal,
): Promise<string[]> {
  const references = [...new Set([source.originUrl, source.sourceReference]
    .filter((reference): reference is string => typeof reference === "string" && reference.length > 0))];
  const quality = extractVideoQuality(
    String(source.resolution || ""),
    String(source.quality || ""),
    String(source.originalFilename || ""),
  );
  let lastBypassError = "";
  const resolvedCandidates: string[] = [];

  for (const reference of references) {
    let publicReference: URL;
    try {
      publicReference = await assertPublicDestination(reference, signal);
    } catch {
      continue;
    }

    let bypass: Awaited<ReturnType<typeof bypassUrl>>;
    try {
      bypass = await bypassUrl(publicReference.toString(), { force: true, signal });
    } catch (error) {
      lastBypassError = error instanceof Error ? error.message : String(error);
      continue;
    }
    if (!bypass.success) {
      lastBypassError = bypass.error;
      continue;
    }

    for (const candidate of rankVideoQualityLinks(quality, bypass.links)) {
      let publicUrl: URL;
      try {
        publicUrl = await assertPublicDestination(candidate.url, signal);
      } catch {
        continue;
      }
      let url: string;
      try {
        url = requiresProviderPageResolution(publicUrl.toString())
          ? await resolveProviderPage(publicUrl.toString(), quality || "", true, signal)
          : publicUrl.toString();
      } catch {
        continue;
      }
      if (url === rejectedUrl || resolvedCandidates.includes(url)) continue;
      resolvedCandidates.push(url);
    }
  }

  if (!resolvedCandidates.length && lastBypassError) {
    throw new Error(`Could not refresh the provider link: ${lastBypassError}`);
  }
  return resolvedCandidates;
}

export async function fetchSourceProbe(
  url: string,
  signal: AbortSignal,
  fetcher = fetchWithValidatedRedirect,
  headTimeoutMs = STREAM_HEAD_PROBE_TIMEOUT_MS,
): Promise<globalThis.Response> {
  const headController = new AbortController();
  const abortHead = () => headController.abort(signal.reason);
  const headTimeout = setTimeout(
    () => headController.abort(new Error("Provider HEAD probe timed out.")),
    headTimeoutMs,
  );
  if (signal.aborted) headController.abort(signal.reason);
  else signal.addEventListener("abort", abortHead, { once: true });

  let response: globalThis.Response | null = null;
  try {
    response = await fetcher(url, {
      method: "HEAD",
      signal: headController.signal,
    });
  } catch (error) {
    if (signal.aborted) throw error;
  } finally {
    clearTimeout(headTimeout);
    signal.removeEventListener("abort", abortHead);
  }

  const retryWithRangeGet = !response ||
    [400, 401, 403, 404, 405, 410, 501].includes(response.status) ||
    response.status >= 500;
  if (!retryWithRangeGet && response) {
    return response;
  }
  await response?.body?.cancel();
  return fetcher(url, {
    method: "GET",
    headers: { Range: "bytes=0-0" },
    signal,
  });
}

async function refreshSourceReference(
  source: Record<string, unknown>,
  sourceId: string,
  rejectedUrl: string,
  init: RequestInit,
  signal: AbortSignal,
): Promise<{ url: string; response: globalThis.Response } | null> {
  const candidates = await resolveSourceCandidatesFromBypass(source, rejectedUrl, signal);
  let sawDefinitiveFailure = false;
  let sawTransientFailure = false;

  for (const url of candidates) {
    let response: globalThis.Response;
    try {
      response = init.method === "HEAD"
        ? await fetchSourceProbe(url, signal)
        : await fetchWithValidatedRedirect(url, { ...init, signal });
    } catch {
      sawTransientFailure = true;
      continue;
    }
    if (responseIsMedia(response) && !isIncompleteResponse(source, response)) {
      const contentType = response.headers.get("content-type")?.split(";")[0].trim();
      const changes = {
        status: "available",
        isAvailable: true,
        supportsStreaming: true,
        supportsRange: response.status === 206 || response.headers.get("accept-ranges")?.toLowerCase() === "bytes",
        mimeType: contentType || null,
        expiresAt: parseCdnExpiresAt(url) ?? null,
        lastCheckedAt: new Date(),
      };
      const referencePersisted = await persistRefreshedSourceReference(
        sourceId,
        url,
        changes,
        updateMediaSource,
      );
      if (!referencePersisted) {
        logger.warn({ sourceId }, "refreshed source URL is already assigned to another source");
      }
      return { url, response };
    }
    if (isDefinitiveSourceFailureStatus(response.status)) sawDefinitiveFailure = true;
    if (isTransientSourceFailureStatus(response.status)) sawTransientFailure = true;
    await response.body?.cancel();
  }

  if (sawDefinitiveFailure && !sawTransientFailure) {
    await updateMediaSource(sourceId, {
      status: "expired",
      isAvailable: false,
      lastCheckedAt: new Date(),
    });
  }
  return null;
}

async function markSourceUnavailable(sourceId: string, status: "expired" | "unauthorized"): Promise<void> {
  await updateMediaSource(sourceId, {
    status,
    isAvailable: false,
    lastCheckedAt: new Date(),
  });
}

async function fetchWithValidatedRedirect(rawUrl: string, init: RequestInit): Promise<globalThis.Response> {
  return fetchPinnedPublicUrl(rawUrl, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(30000),
  });
}

async function authorize(req: AuthenticatedRequest, res: ExpressResponse, mediaId: string, sourceId: string) {
  const token = typeof req.query.token === "string" ? req.query.token : "";
  const download = req.query.download === "1";
  if (!token) {
    res.status(401).json({ error: "Playback authorization is required." });
    return null;
  }
  const claims = verifyPlaybackToken(token, mediaId, sourceId, download ? "download" : "playback");
  const playbackUserId = req.authUser?.id || "anonymous";
  if (!claims || claims.userId !== playbackUserId) {
    res.status(401).json({ error: "Invalid playback authorization." });
    return null;
  }
  const session = await getPlaybackSession(createHash("sha256").update(token).digest("hex"));
  if (!session || session.mediaId !== mediaId || session.userId !== playbackUserId) {
    res.status(401).json({ error: "Playback authorization expired or revoked." });
    return null;
  }
  const source = await getMediaSourceById(sourceId);
  if (!source || String(source.mediaId) !== mediaId || session.sourceId !== sourceId) {
    res.status(403).json({ error: "Source is not authorized for this media item." });
    return null;
  }
  if (source.isActive === false || (source.isAvailable === false && !canRefreshSource(source))) {
    res.status(410).json({ error: "Source is disabled or unavailable." });
    return null;
  }
  if (source.expiresAt && new Date(String(source.expiresAt)).getTime() <= Date.now() && !canRefreshSource(source)) {
    res.status(410).json({ error: "Source has expired." });
    return null;
  }
  if (!download && source.supportsStreaming !== true) {
    res.status(422).json({ error: "Source does not support streaming." });
    return null;
  }
  if (source.provider !== "direct") {
    res.status(422).json({ error: "This route only supports direct HTTP/HTTPS sources." });
    return null;
  }
  return source;
}

async function handle(req: AuthenticatedRequest, res: ExpressResponse, headOnly: boolean) {
  const mediaId = typeof req.params.mediaId === "string" ? req.params.mediaId : "";
  const sourceId = typeof req.params.sourceId === "string" ? req.params.sourceId : "";
  const source = await authorize(req, res, mediaId, sourceId);
  if (!source) return;
  const download = req.query.download === "1";
  const startupController = new AbortController();
  const startupTimeout = setTimeout(
    () => startupController.abort(new Error("Media source timed out during playback startup.")),
    STREAM_STARTUP_TIMEOUT_MS,
  );
  startupTimeout.unref();
  const startupSignal = startupController.signal;
  let streamToken: symbol | null = null;
  const clientDisconnect = abortOnStreamClientDisconnect(res, startupController);

  try {
    let rawUrl: string;
    let head: globalThis.Response;
    try {
      rawUrl = await resolveProviderPage(
        String(source.sourceReference),
        String(source.quality || ""),
        false,
        startupSignal,
      );
      head = await fetchSourceProbe(rawUrl, startupSignal);
    } catch (error) {
      if (startupSignal.aborted || !canRefreshSource(source)) throw error;
      const refreshed = await refreshSourceReference(
        source,
        sourceId,
        String(source.sourceReference),
        { method: "HEAD" },
        startupSignal,
      );
      if (!refreshed) {
        res.status(502).json({ error: "The direct source could not be refreshed." });
        return;
      }
      rawUrl = refreshed.url;
      head = refreshed.response;
    }
    if (
      (head.status === 401 || head.status === 403) &&
      requiresProviderPageResolution(String(source.sourceReference))
    ) {
      await head.body?.cancel();
      rawUrl = await resolveProviderPage(
        String(source.sourceReference),
        String(source.quality || ""),
        true,
        startupSignal,
      );
      head = await fetchWithValidatedRedirect(rawUrl, { method: "HEAD", signal: startupSignal });
    }
    if (
      requiresProviderPageResolution(head.url) &&
      (head.status === 401 || head.status === 403 || /text\/html|application\/json/i.test(head.headers.get("content-type") || ""))
    ) {
      const landingUrl = head.url;
      await head.body?.cancel();
      rawUrl = await resolveProviderPage(landingUrl, String(source.quality || ""), true, startupSignal);
      head = await fetchSourceProbe(rawUrl, startupSignal);
    }
    if (needsSourceRefresh(head) && canRefreshSource(source)) {
      await head.body?.cancel();
      const refreshed = await refreshSourceReference(source, sourceId, rawUrl, { method: "HEAD" }, startupSignal);
      if (refreshed) {
        rawUrl = refreshed.url;
        head = refreshed.response;
      }
    }
    if (head.status === 401 || head.status === 403) {
      await markSourceUnavailable(sourceId, "unauthorized");
      res.status(403).json({ error: "The provider requires authorization." });
      return;
    }
    if (head.status === 404 || head.status === 410) {
      await markSourceUnavailable(sourceId, "expired");
      res.status(410).json({ error: "The direct source is no longer available." });
      return;
    }
    if (!head.ok && head.status !== 206) {
      res.status(502).json({ error: `Direct source returned HTTP ${head.status}.` });
      return;
    }

    const contentType = normalizeMimeType(
      head.headers.get("content-type") || String(source.mimeType || ""),
      source.container,
      source.originalFilename,
    );
    res.setHeader("Content-Disposition", streamContentDisposition(sourceId, contentType, source, download));
    const lengthHeader = head.headers.get("content-length");
    const totalFromRange = head.headers.get("content-range")?.match(/\/(\d+)$/)?.[1];
    const size = totalFromRange ? Number(totalFromRange) : lengthHeader ? Number(lengthHeader) : NaN;
    const expectedSize = Number(source.fileSize);
    if (Number.isFinite(expectedSize) && expectedSize > 1024 * 1024 && Number.isFinite(size) && size < expectedSize / 100) {
      await head.body?.cancel();
      res.status(502).json({ error: "Provider returned an incomplete response instead of the indexed media file." });
      return;
    }
    if (/text\/html|application\/json/i.test(contentType)) {
      await head.body?.cancel();
      res.status(502).json({ error: "Provider returned a web page instead of the media file." });
      return;
    }
    const acceptsRanges = head.status === 206 || head.headers.get("accept-ranges")?.toLowerCase() === "bytes";
    const rangeHeader = typeof req.headers.range === "string" ? req.headers.range : undefined;
    await head.body?.cancel();

    if (headOnly) {
      clearTimeout(startupTimeout);
      res.setHeader("Accept-Ranges", acceptsRanges ? "bytes" : "none");
      res.setHeader("Content-Type", contentType);
      if (Number.isSafeInteger(size) && size >= 0) res.setHeader("Content-Length", String(size));
      res.status(200).end();
      return;
    }

    if (rangeHeader && !acceptsRanges) {
      res.setHeader("Accept-Ranges", "none");
    }

    const parsed = rangeHeader && Number.isSafeInteger(size)
      ? parseByteRange(rangeHeader, size)
      : null;
    if (rangeHeader && Number.isSafeInteger(size) && parsed === null) {
      res.setHeader("Content-Range", `bytes */${size}`);
      res.status(416).end();
      return;
    }

    streamToken = reserveStreamSlot();
    if (!streamToken) {
      res.status(503).json({ error: "Too many concurrent streams." });
      return;
    }

    const requestInit: RequestInit = {
      method: "GET",
      headers: rangeHeader ? { Range: rangeHeader } : {},
      signal: startupSignal,
    };
    let upstream: globalThis.Response;
    try {
      upstream = await fetchWithValidatedRedirect(rawUrl, requestInit);
    } catch (error) {
      if (startupSignal.aborted || !canRefreshSource(source)) throw error;
      const refreshed = await refreshSourceReference(source, sourceId, rawUrl, requestInit, startupSignal);
      if (!refreshed) throw error;
      rawUrl = refreshed.url;
      upstream = refreshed.response;
    }
    if (
      (upstream.status === 401 || upstream.status === 403) &&
      requiresProviderPageResolution(String(source.sourceReference))
    ) {
      await upstream.body?.cancel();
      rawUrl = await resolveProviderPage(
        String(source.sourceReference),
        String(source.quality || ""),
        true,
        startupSignal,
      );
      upstream = await fetchWithValidatedRedirect(rawUrl, {
        method: "GET",
        headers: rangeHeader ? { Range: rangeHeader } : {},
        signal: startupSignal,
      });
    } else if (
      requiresProviderPageResolution(upstream.url) &&
      /text\/html|application\/json/i.test(upstream.headers.get("content-type") || "")
    ) {
      const landingUrl = upstream.url;
      await upstream.body?.cancel();
      rawUrl = await resolveProviderPage(landingUrl, String(source.quality || ""), false, startupSignal);
      upstream = await fetchWithValidatedRedirect(rawUrl, {
        method: "GET",
        headers: rangeHeader ? { Range: rangeHeader } : {},
        signal: startupSignal,
      });
    }
    if (needsSourceRefresh(upstream) && canRefreshSource(source)) {
      await upstream.body?.cancel();
      const refreshed = await refreshSourceReference(source, sourceId, rawUrl, {
        method: "GET",
        headers: rangeHeader ? { Range: rangeHeader } : {},
      }, startupSignal);
      if (refreshed) {
        rawUrl = refreshed.url;
        upstream = refreshed.response;
      }
    }
    if (upstream.status === 401 || upstream.status === 403) {
      await markSourceUnavailable(sourceId, "unauthorized");
      res.status(403).json({ error: "The provider requires authorization." });
      return;
    }
    if (upstream.status === 404 || upstream.status === 410) {
      await markSourceUnavailable(sourceId, "expired");
      res.status(410).json({ error: "The direct source is no longer available." });
      return;
    }
    if (!upstream.ok && upstream.status !== 206) {
      res.status(upstream.status).json({ error: "Direct source unavailable." });
      return;
    }

    const responseType = normalizeMimeType(
      upstream.headers.get("content-type") || contentType,
      source.container,
      source.originalFilename,
    );
    if (/text\/html|application\/json/i.test(responseType)) {
      await upstream.body?.cancel();
      res.status(502).json({ error: "Provider returned a web page instead of the media file." });
      return;
    }
    if (!upstream.body) {
      res.setHeader("Content-Type", responseType);
      res.status(upstream.status === 206 ? 206 : 200).end();
      return;
    }

    const reader = upstream.body.getReader();
    const firstChunk = await reader.read();
    clearTimeout(startupTimeout);
    if (!firstChunk.done && looksLikeProviderError(firstChunk.value)) {
      await reader.cancel();
      res.status(502).json({ error: "Provider returned an error page instead of the media file." });
      return;
    }

    res.setHeader("Accept-Ranges", upstream.headers.get("accept-ranges") || (acceptsRanges ? "bytes" : "none"));
    res.setHeader("Content-Type", responseType);
    res.setHeader("Cache-Control", "private, no-store");
    const upstreamLength = upstream.headers.get("content-length");
    if (upstreamLength) res.setHeader("Content-Length", upstreamLength);
    const upstreamRange = upstream.headers.get("content-range");
    if (upstreamRange) res.setHeader("Content-Range", upstreamRange);
    const etag = upstream.headers.get("etag");
    if (etag) res.setHeader("ETag", etag);
    const lastModified = upstream.headers.get("last-modified");
    if (lastModified) res.setHeader("Last-Modified", lastModified);

    res.status(upstream.status === 206 ? 206 : 200);
    try {
      if (!firstChunk.done && !res.write(Buffer.from(firstChunk.value)) && !res.destroyed) {
        await waitForDrainOrClose(res);
      }
      while (!clientDisconnect.disconnected() && !res.destroyed) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!res.write(Buffer.from(value)) && !res.destroyed) {
          await waitForDrainOrClose(res);
        }
      }
    } finally {
      await reader.cancel().catch(() => {});
      if (!res.writableEnded) res.end();
    }
  } catch (error) {
    clearTimeout(startupTimeout);
    if (clientDisconnect.disconnected() || res.destroyed) {
      return;
    }
    if (!res.headersSent) {
      res.status(502).json({
        error: startupSignal.aborted
          ? "Media source timed out during playback startup."
          : error instanceof Error ? error.message : "Direct source unavailable.",
      });
    } else {
      res.destroy();
    }
  } finally {
    clearTimeout(startupTimeout);
    clientDisconnect.cleanup();
    if (streamToken) releaseStreamSlot(streamToken);
  }
}

router.head("/playback/:mediaId/stream/:sourceId", optionalAuth, (req: AuthenticatedRequest, res) => {
  void handle(req, res, true);
});
router.get("/playback/:mediaId/stream/:sourceId", streamLimiter, optionalAuth, (req: AuthenticatedRequest, res) => {
  void handle(req, res, false);
});

export default router;
