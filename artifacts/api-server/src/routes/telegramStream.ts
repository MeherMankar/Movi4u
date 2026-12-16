import { Router, type IRouter, type Request, type Response } from "express";
import bigInt from "big-integer";
import { Api } from "telegram";
import { parseByteRange } from "../lib/httpRange";
import { getTelegramMessage, parseTelegramReference } from "../lib/telegramStream";

const router: IRouter = Router();
const activeStreams = new Set<string>();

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

async function handleStream(req: Request, res: Response, headOnly: boolean) {
  const sourceId = typeof req.params.sourceId === "string" ? req.params.sourceId : "";
  const reference = parseTelegramReference(sourceId);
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
    res.status(parsedRange ? 206 : 200);

    if (headOnly) {
      res.end();
      return;
    }
    if (streamLimitReached()) {
      res.status(503).end();
      return;
    }

    const streamKey = `${req.ip}:${sourceId}`;
    activeStreams.add(streamKey);
    let cancelled = false;
    req.on("close", () => { cancelled = true; });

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

router.get("/telegram/stream/:sourceId", (req, res) => handleStream(req, res, false));
router.head("/telegram/stream/:sourceId", (req, res) => handleStream(req, res, true));

export default router;
