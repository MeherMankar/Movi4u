import { Router, type IRouter } from "express";
import { findSourceAdapter } from "../lib/sourceResolver";
import {
  savePlaybackProgress,
  getPlaybackHistory,
  getUserPlaybackHistory,
  deletePlaybackHistory,
  isDuplicateKeyError,
  getMediaSourceById,
  getMediaItemById,
  createPlaybackSession,
} from "@workspace/db/mongo";
import { requireAuth, requireOwner, type AuthenticatedRequest } from "../lib/auth";
import { createPlaybackToken } from "../lib/playbackToken";
import { createHash } from "node:crypto";
import { createRateLimiter } from "../lib/rateLimit";

const router: IRouter = Router();
const playbackLimiter = createRateLimiter({
  windowMs: Number(process.env.PLAYBACK_RATE_WINDOW_MS || 10 * 60 * 1000),
  limit: Number(process.env.PLAYBACK_RATE_LIMIT || 60),
  name: "playback",
});

router.post("/playback/history", requireAuth, async (req: AuthenticatedRequest, res) => {
  const userId = String(req.authUser?.id || "");
  const mediaId = typeof req.body?.mediaId === "string" ? req.body.mediaId : "";
  if (!userId || !mediaId) {
    res.status(400).json({ error: "userId and mediaId are required." });
    return;
  }
  try {
    const record = await savePlaybackProgress({
      userId,
      mediaId,
      episodeId: typeof req.body?.episodeId === "string" ? req.body.episodeId : "",
      playbackPosition: Number(req.body?.playbackPosition || 0),
      duration: Number(req.body?.duration || 0),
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

router.post("/media/:id/playback", playbackLimiter, requireAuth, async (req: AuthenticatedRequest, res) => {
  const mediaId = typeof req.params.id === "string" ? req.params.id : "";
  const sourceId = typeof req.body?.sourceId === "string" ? req.body.sourceId : "";
  if (!sourceId) {
    res.status(400).json({ error: "sourceId is required." });
    return;
  }
  const media = await getMediaItemById(mediaId);
  if (!media) {
    res.status(404).json({ error: "Media item not found." });
    return;
  }
  const source = await getMediaSourceById(sourceId);
  if (!source || String(source.mediaId) !== mediaId) {
    res.status(404).json({ error: "Authorized source not found for this media item." });
    return;
  }
  const provider = String(source.provider);
  const reference = String(source.sourceReference);
  const adapter = findSourceAdapter(provider, reference);
  if (!adapter) {
    res.status(422).json({ error: "Unsupported provider or invalid source reference." });
    return;
  }

  try {
    const resolved = await adapter.resolve(reference);
    const result = await adapter.validate(resolved);
    if (result.status !== "available") {
      res.status(result.status === "expired" ? 410 : result.status === "unauthorized" ? 403 : 502).json({
        error: result.status,
      });
      return;
    }
    const ttlSeconds = Number(process.env.PLAYBACK_SESSION_TTL_SECONDS || 300);
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const token = createPlaybackToken(mediaId, reference, String(req.authUser?.id), ttlSeconds);
    await createPlaybackSession({
      tokenHash: createHash("sha256").update(token).digest("hex"),
      userId: String(req.authUser?.id),
      mediaId,
      sourceId: reference,
      expiresAt,
    });
    res.json({
      playbackToken: token,
      expiresAt: expiresAt.toISOString(),
      provider: result.source.provider,
      playbackType: result.source.playbackType,
      url: result.source.resolvedUrl,
      mimeType: result.source.mimeType,
      supportsRange: result.source.supportsRange,
      metadata: result.source.metadata,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Source validation failed.";
    res.status(422).json({ error: message });
  }
});

router.get("/sources/:id/health", requireAuth, requireOwner, (_req, res) => {
  res.status(404).json({ error: "Source health lookup requires a persisted media source." });
});

export default router;
