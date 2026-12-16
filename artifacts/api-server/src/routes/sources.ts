import { Router, type IRouter } from "express";
import { findSourceAdapter } from "../lib/sourceResolver";

const router: IRouter = Router();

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
