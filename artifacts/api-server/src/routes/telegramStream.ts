import { Router, type IRouter, type Request, type Response } from "express";
import bigInt from "big-integer";
import { Api } from "telegram";
import { parseByteRange } from "../lib/httpRange";
import { getTelegramMessage, hasTelegramBotMtprotoCredentials, parseTelegramReference } from "../lib/telegramStream";
import { optionalAuth, type AuthenticatedRequest } from "../lib/auth";
import { verifyPlaybackToken } from "../lib/playbackToken";
import { getMediaSourceById, getPlaybackSession } from "@workspace/db/mongo";
import { createHash } from "node:crypto";
import { createRateLimiter } from "../lib/rateLimit";
import {
  downloadTelegramBotFile,
  getTelegramBotFileInfo,
  TelegramBotApiError,
} from "../lib/telegramBotApi";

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

function contentDispositionExtension(mimeType: string): string {
  return ({
    "video/mp4": "mp4",
    "video/webm": "webm",
    "video/x-matroska": "mkv",
    "video/quicktime": "mov",
    "video/x-msvideo": "avi",
    "video/mpeg": "mpeg",
  } as Record<string, string>)[mimeType] || "bin";
}

async function waitForDrainOrClose(res: Response): Promise<void> {
  await new Promise<void>((resolve) => {
    const finish = () => {
      res.off("drain", finish);
      res.off("close", finish);
      resolve();
    };
    res.once("drain", finish);
    res.once("close", finish);
  });
}

async function handleBotApiStream(
  req: AuthenticatedRequest,
  res: Response,
  source: Record<string, unknown>,
  headOnly: boolean,
  download: boolean,
): Promise<void> {
  const fileId = String(source.telegramFileId || "");
  const info = await getTelegramBotFileInfo(fileId, {
    knownFileSize: typeof source.fileSize === "number" ? source.fileSize : undefined,
  });
  const range = typeof req.headers.range === "string" ? req.headers.range : undefined;
  const parsedRange = parseByteRange(range, info.fileSize);
  if (range && parsedRange === null) {
    res.setHeader("Content-Range", `bytes */${info.fileSize}`);
    res.status(416).end();
    return;
  }
  if (!headOnly && streamLimitReached()) {
    res.status(503).json({ error: "Maximum concurrent Telegram streams reached." });
    return;
  }

  const start = parsedRange?.start ?? 0;
  const end = parsedRange?.end ?? info.fileSize - 1;
  const length = end - start + 1;
  const mimeTypeValue = String(source.mimeType || "").toLowerCase();
  const mimeType = mimeTypeValue.startsWith("video/") || mimeTypeValue.startsWith("audio/")
    ? mimeTypeValue
    : "application/octet-stream";
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Content-Type", mimeType);
  res.setHeader("Content-Length", String(length));
  if (parsedRange) res.setHeader("Content-Range", `bytes ${start}-${end}/${info.fileSize}`);
  if (download) {
    res.setHeader("Content-Disposition", `attachment; filename="movi4u-${String(source.id)}.${contentDispositionExtension(mimeType)}"`);
  }
  res.status(parsedRange ? 206 : 200);
  if (headOnly) {
    res.end();
    return;
  }

  const streamKey = Symbol("telegram-bot-api-stream");
  activeStreams.add(streamKey);
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) controller.abort();
  });
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  try {
    const upstream = await downloadTelegramBotFile(info, {
      range,
      signal: controller.signal,
    });
    if (parsedRange && upstream.status === 206) {
      const upstreamRange = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(upstream.headers.get("content-range") || "");
      if (!upstreamRange || Number(upstreamRange[1]) !== start || Number(upstreamRange[2]) < end) {
        await upstream.body?.cancel();
        throw new TelegramBotApiError("Telegram file server returned an invalid byte range.", 502);
      }
    } else if (upstream.status !== 200) {
      await upstream.body?.cancel();
      throw new TelegramBotApiError("Telegram file server returned an unexpected response.", 502);
    }

    reader = upstream.body?.getReader() || null;
    if (!reader) throw new TelegramBotApiError("Telegram file server returned an empty response.", 502);
    let upstreamOffset = upstream.status === 206 && parsedRange ? start : 0;
    let bytesSent = 0;
    while (bytesSent < length && !controller.signal.aborted && !res.destroyed) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunkStart = Math.max(start - upstreamOffset, 0);
      const chunkEnd = Math.min(end - upstreamOffset + 1, value.byteLength);
      if (chunkEnd > chunkStart) {
        const chunk = Buffer.from(value.subarray(chunkStart, chunkEnd));
        if (!res.write(chunk)) await waitForDrainOrClose(res);
        bytesSent += chunk.byteLength;
      }
      upstreamOffset += value.byteLength;
    }
    if (controller.signal.aborted || res.destroyed) return;
    if (bytesSent !== length) {
      res.destroy(new Error("Telegram file stream ended before the requested range was complete."));
      return;
    }
    res.end();
  } finally {
    if (reader) {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    activeStreams.delete(streamKey);
  }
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
  const userbotEnabled = process.env.ENABLE_TELEGRAM_STREAMING === "true";
  const botMtprotoEnabled = hasTelegramBotMtprotoCredentials() && !userbotEnabled;
  if (typeof source.telegramFileId === "string" && process.env.TELEGRAM_BOT_TOKEN && !userbotEnabled) {
    try {
      await handleBotApiStream(req, res, source, headOnly, download);
      return;
    } catch (error) {
      if (
        error instanceof TelegramBotApiError &&
        error.statusCode === 413 &&
        botMtprotoEnabled
      ) {
        // Continue with the bot-authenticated MTProto transport for large files.
      } else {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        for (const header of ["Accept-Ranges", "Cache-Control", "Content-Type", "Content-Length", "Content-Range", "Content-Disposition"]) {
          res.removeHeader(header);
        }
        const message = error instanceof Error ? error.message : "Telegram media unavailable.";
        const status = error instanceof TelegramBotApiError ? error.statusCode : 502;
        res.status(status).json({ error: message });
        return;
      }
    }
  }
  const reference = parseTelegramReference(String(source.sourceReference));
  if (!reference) {
    res.status(404).json({ error: "Invalid Telegram source reference." });
    return;
  }
  const authMode = botMtprotoEnabled ? "bot" : "userbot";
  if (!botMtprotoEnabled && !userbotEnabled) {
    res.status(503).json({
      error: "Telegram streaming needs a Bot API file ID, bot-token MTProto credentials, or the optional userbot session.",
    });
    return;
  }

  try {
    const media = await getTelegramMessage(reference, authMode);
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
      const fileName = `movi4u-${sourceId}.${contentDispositionExtension(mimeType)}`;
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
