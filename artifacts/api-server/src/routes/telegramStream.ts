import { Router, type IRouter, type Request, type Response } from "express";
import bigInt from "big-integer";
import { Api } from "telegram";
import { parseByteRange } from "../lib/httpRange";
import { getTelegramMessage, parseTelegramReference } from "../lib/telegramStream";
import { optionalAuth, type AuthenticatedRequest } from "../lib/auth";
import { verifyPlaybackToken } from "../lib/playbackToken";
import { getMediaSourceById, getPlaybackSession } from "@workspace/db/mongo";
import { createHash } from "node:crypto";
import { createRateLimiter } from "../lib/rateLimit";

const router: IRouter = Router();
const activeStreams = new Set<symbol>();
const streamInitLimiter = createRateLimiter({
  windowMs: Number(process.env.STREAM_RATE_WINDOW_MS || 10 * 60 * 1000),
  limit: Number(process.env.STREAM_RATE_LIMIT || 120),
  name: "stream",
});

function parseMime(document: InstanceType<typeof Api.Document>): string {
  const mime = String(document.mimeType || "").toLowerCase();
  return mime.startsWith("video/") || mime.startsWith("audio/")
    ? mime
    : "application/octet-stream";
}

function streamLimitReached(): boolean {
  const maximum = Number(process.env.MAX_CONCURRENT_STREAMS || 4);
  if (!Number.isSafeInteger(maximum) || maximum < 1) return false;
  return activeStreams.size >= maximum;
}

function telegramLocation(document: InstanceType<typeof Api.Document>) {
  return new Api.InputDocumentFileLocation({
    id: document.id,
    accessHash: document.accessHash,
    fileReference: document.fileReference,
    thumbSize: "",
  });
}

async function handleStream(req: AuthenticatedRequest, res: Response, headOnly: boolean) {
  const sourceId = typeof req.params.sourceId === "string" ? req.params.sourceId : "";
  const token = typeof req.query.token === "string" ? req.query.token : "";
  const mediaId = typeof req.query.mediaId === "string" ? req.query.mediaId : undefined;
  const download = req.query.download === "1";
  const claims = token ? verifyPlaybackToken(token, mediaId, sourceId, download ? "download" : "playback") : null;
  const playbackUserId = req.authUser?.id || "anonymous";
  if (!claims || claims.userId !== playbackUserId) {
    res.status(401).json({ error: "Valid playback authorization is required." });
    return;
  }
  const session = await getPlaybackSession(createHash("sha256").update(token).digest("hex"));
  if (!session || session.sourceId !== sourceId || session.userId !== playbackUserId ||
      (mediaId && session.mediaId !== mediaId)) {
    res.status(401).json({ error: "Playback authorization expired or revoked." });
    return;
  }
  const source = await getMediaSourceById(sourceId);
  if (!source || source.provider !== "telegram" ||
      (mediaId && String(source.mediaId) !== mediaId)) {
    res.status(403).json({ error: "Telegram source is not authorized for this media item." });
    return;
  }
  if (source.isActive === false || source.isAvailable === false ||
      (source.expiresAt && new Date(String(source.expiresAt)).getTime() <= Date.now())) {
    res.status(410).json({ error: "Telegram source is disabled, unavailable, or expired." });
    return;
  }
  const reference = parseTelegramReference(String(source.sourceReference));
  if (!reference) {
    res.status(404).json({ error: "Invalid Telegram source reference." });
    return;
  }

  try {
    const media = await getTelegramMessage(reference);
    const mimeType = parseMime(media.document);
    const range = typeof req.headers.range === "string" ? req.headers.range : undefined;
    const parsedRange = parseByteRange(range, media.size);

    if (range && parsedRange === null) {
      res.setHeader("Content-Range", `bytes */${media.size}`);
      res.status(416).end();
      return;
    }

    const start = parsedRange?.start ?? 0;
    const end = parsedRange?.end ?? media.size - 1;
    const length = end - start + 1;

    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Type", mimeType);
    res.setHeader("Content-Length", String(length));
    if (parsedRange) res.setHeader("Content-Range", `bytes ${start}-${end}/${media.size}`);
    if (download) {
      const extension = ({
        "video/mp4": "mp4",
        "video/webm": "webm",
        "video/x-matroska": "mkv",
        "video/quicktime": "mov",
        "video/x-msvideo": "avi",
        "video/mpeg": "mpeg",
      } as Record<string, string>)[mimeType] || "bin";
      const fileName = `movi4u-${sourceId}.${extension}`;
      res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
    }
    res.status(parsedRange ? 206 : 200);

    if (headOnly) {
      res.end();
      return;
    }
    if (streamLimitReached()) {
      res.status(503).end();
      return;
    }

    const streamKey = Symbol("telegram-stream");
    activeStreams.add(streamKey);
    let cancelled = false;
    res.on("close", () => {
      if (!res.writableEnded) cancelled = true;
    });

    try {
      const chunkSize = 64 * 1024;
      for await (const chunk of media.client.iterDownload({
        file: telegramLocation(media.document),
        offset: bigInt(start),
        limit: length,
        stride: chunkSize,
        chunkSize,
        requestSize: chunkSize,
        fileSize: bigInt(media.size),
        dcId: media.document.dcId,
        msgData: [media.entity, reference.messageId],
      })) {
        if (cancelled || res.destroyed) break;
        if (!res.write(Buffer.from(chunk))) {
          await new Promise<void>((resolve) => res.once("drain", resolve));
        }
      }
      if (!res.writableEnded) res.end();
    } finally {
      activeStreams.delete(streamKey);
    }
  } catch (error) {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const message = error instanceof Error ? error.message : "Telegram media unavailable.";
    const status = /disabled|not configured/.test(message) ? 503 : /not contain|access|not found|unavailable/i.test(message) ? 404 : 502;
    res.status(status).json({ error: message });
  }
}

router.get("/telegram/stream/:sourceId", streamInitLimiter, optionalAuth, (req: AuthenticatedRequest, res) => handleStream(req, res, false));
router.head("/telegram/stream/:sourceId", optionalAuth, (req: AuthenticatedRequest, res) => handleStream(req, res, true));

export default router;
