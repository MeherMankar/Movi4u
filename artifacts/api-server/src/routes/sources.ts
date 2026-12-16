import { Router, type IRouter } from "express";
import { findSourceAdapter } from "../lib/sourceResolver";
import {
  savePlaybackProgress,
  getPlaybackHistory,
  getUserPlaybackHistory,
  deletePlaybackHistory,
  isDuplicateKeyError,
} from "@workspace/db/mongo";

const router: IRouter = Router();

router.post("/playback/history", async (req, res) => {
  const userId = typeof req.body?.userId === "string" ? req.body.userId : "";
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

router.get("/playback/history/:userId", async (req, res) => {
  const mediaId = typeof req.query.mediaId === "string" ? req.query.mediaId : "";
  const episodeId = typeof req.query.episodeId === "string" ? req.query.episodeId : "";
  if (mediaId) {
    res.json(await getPlaybackHistory(req.params.userId, mediaId, episodeId));
    return;
  }
  const limit = typeof req.query.limit === "string" ? Number(req.query.limit) : 100;
  res.json(await getUserPlaybackHistory(req.params.userId, limit));
});

router.delete("/playback/history/:userId", async (req, res) => {
  const mediaId = typeof req.query.mediaId === "string" ? req.query.mediaId : "";
  if (!mediaId) {
    res.status(400).json({ error: "mediaId is required." });
    return;
  }
  const episodeId = typeof req.query.episodeId === "string" ? req.query.episodeId : "";
  res.json({ deleted: await deletePlaybackHistory(req.params.userId, mediaId, episodeId) });
});

router.post("/media/:id/playback", async (req, res) => {
  const provider = typeof req.body?.provider === "string" ? req.body.provider : "";
  const reference = typeof req.body?.reference === "string" ? req.body.reference : "";
  if (!provider || !reference) {
    res.status(400).json({ error: "provider and reference are required." });
    return;
  }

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
    res.json({
      provider: result.source.provider,
      playbackType: result.source.playbackType,
      url: result.source.resolvedUrl,
      mimeType: result.source.mimeType,
      supportsRange: result.source.supportsRange,
      expiresAt: result.source.expiresAt,
      metadata: result.source.metadata,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Source validation failed.";
    res.status(422).json({ error: message });
  }
});

router.get("/sources/:id/health", (_req, res) => {
  res.status(404).json({ error: "Source health lookup requires a persisted media source." });
});

export default router;
