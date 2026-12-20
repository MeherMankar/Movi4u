import { Router } from "express";
import { z } from "zod";
import { createPlaybackTelemetry } from "@workspace/db/mongo";
import { optionalAuth, type AuthenticatedRequest } from "../lib/auth";

const router = Router();
const telemetrySchema = z.object({
  mediaId: z.string().trim().min(1).max(100).optional(),
  sourceId: z.string().trim().min(1).max(100).optional(),
  event: z.enum(["startup", "waiting", "playing", "error", "qualitychange"]),
  quality: z.string().trim().max(100).optional(),
  auto: z.boolean().optional(),
  positionSeconds: z.number().finite().nonnegative().max(86400).optional(),
});

router.post("/playback/telemetry", optionalAuth, async (req: AuthenticatedRequest, res) => {
  const parsed = telemetrySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid playback telemetry.", details: parsed.error.flatten() });
    return;
  }
  try {
    await createPlaybackTelemetry({
      ...parsed.data,
      userId: req.authUser?.id || null,
    });
    res.status(204).end();
  } catch (error) {
    res.status(502).json({ error: "Playback telemetry is temporarily unavailable." });
  }
});

export default router;
