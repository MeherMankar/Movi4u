import { Router, type IRouter } from "express";
import { z } from "zod";
import { convertSrtToVtt, validateVtt } from "../lib/subtitles";
import { getMediaItemById, getMediaSourceById } from "@workspace/db/mongo";
import { assertPublicDestination } from "../lib/sourceAdapters";
import { optionalAuth, type AuthenticatedRequest } from "../lib/auth";
import { verifyPlaybackToken } from "../lib/playbackToken";
import { getPlaybackSession } from "@workspace/db/mongo";
import { createHash } from "node:crypto";

const router: IRouter = Router();

const subtitleSchema = z.object({
  format: z.enum(["srt", "vtt"]),
  content: z.string().min(1).max(100_000),
  language: z.string().trim().min(2).max(20).optional(),
  label: z.string().trim().max(100).optional(),
});

type SubtitleTrackMetadata = {
  id: string;
  sourceId: string;
  language: string;
  label?: string;
  format: "vtt" | "srt";
  default?: boolean;
};

function subtitleTracks(media: Record<string, unknown> | null): SubtitleTrackMetadata[] {
  if (!media || typeof media !== "object") return [];
  const metadata = media.metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return [];
  const tracks = (metadata as Record<string, unknown>).subtitleTracks;
  return Array.isArray(tracks) ? tracks.filter((track): track is SubtitleTrackMetadata =>
    Boolean(track && typeof track === "object" && typeof (track as Record<string, unknown>).id === "string")) : [];
}

async function authorizeSubtitleRequest(req: AuthenticatedRequest, res: import("express").Response, mediaId: string) {
  const token = typeof req.query.token === "string" ? req.query.token : "";
  if (!token) {
    res.status(401).json({ error: "Playback authorization is required." });
    return null;
  }
  const playbackUserId = req.authUser?.id || "anonymous";
  const claims = verifyPlaybackToken(token, mediaId, undefined, "playback");
  if (!claims || claims.userId !== playbackUserId) {
    res.status(401).json({ error: "Invalid playback authorization." });
    return null;
  }
  const session = await getPlaybackSession(createHash("sha256").update(token).digest("hex"));
  if (!session || session.mediaId !== mediaId || session.userId !== playbackUserId) {
    res.status(401).json({ error: "Playback authorization expired or revoked." });
    return null;
  }
  const source = await getMediaSourceById(claims.sourceId);
  if (!source || String(source.mediaId) !== mediaId) {
    res.status(403).json({ error: "Subtitle track source is not authorized." });
    return null;
  }
  return claims;
}

router.post("/subtitles/convert", (req, res) => {
  const parsed = subtitleSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid subtitle input." });
    return;
  }
  try {
    const webvtt = parsed.data.format === "srt"
      ? convertSrtToVtt(parsed.data.content)
      : validateVtt(parsed.data.content);
    res.json({
      format: "vtt",
      language: parsed.data.language || null,
      label: parsed.data.label || null,
      content: webvtt,
    });
  } catch {
    res.status(400).json({ error: "Invalid subtitle input." });
  }
});

router.get("/media/:mediaId/subtitles", optionalAuth, async (req: AuthenticatedRequest, res) => {
  const mediaId = String(req.params.mediaId || "");
  if (!await authorizeSubtitleRequest(req, res, mediaId)) return;
  const media = await getMediaItemById(mediaId);
  if (!media) {
    res.status(404).json({ error: "Media item not found." });
    return;
  }
  const tracks = subtitleTracks(media);
  const safeTracks = [];
  for (const track of tracks) {
    if (!track || typeof track !== "object") continue;
    const id = typeof track.id === "string" ? track.id.slice(0, 100) : "";
    const sourceId = typeof track.sourceId === "string" ? track.sourceId : "";
    const language = typeof track.language === "string" ? track.language.slice(0, 20) : "";
    const label = typeof track.label === "string" ? track.label.slice(0, 100) : language;
    const format = track.format === "srt" || track.format === "vtt" ? track.format : "";
    if (!id || !sourceId || !language || !format) continue;
    const source = await getMediaSourceById(sourceId);
    if (!source || String(source.mediaId) !== mediaId || source.provider !== "direct" || source.isActive === false || source.isAvailable === false) continue;
    safeTracks.push({
      id,
      language,
      label,
      format,
      default: track.default === true,
      available: true,
    });
  }
  res.json({ tracks: safeTracks });
});

router.get("/media/:mediaId/subtitles/:trackId/content", optionalAuth, async (req: AuthenticatedRequest, res) => {
  const mediaId = String(req.params.mediaId || "");
  const trackId = String(req.params.trackId || "");
  if (!await authorizeSubtitleRequest(req, res, mediaId)) return;
  const media = await getMediaItemById(mediaId);
  if (!media) {
    res.status(404).json({ error: "Media item not found." });
    return;
  }
  const track = subtitleTracks(media).find((candidate) => candidate.id === trackId);
  if (!track || typeof track.sourceId !== "string") {
    res.status(404).json({ error: "Subtitle track not found." });
    return;
  }
  const source = await getMediaSourceById(track.sourceId);
  if (!source || String(source.mediaId) !== mediaId || source.provider !== "direct" || source.isActive === false || source.isAvailable === false) {
    res.status(404).json({ error: "Subtitle track not available." });
    return;
  }
  try {
    const url = await assertPublicDestination(String(source.sourceReference));
    const upstream = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!upstream.ok) {
      res.status(502).json({ error: "Subtitle track unavailable." });
      return;
    }
    const content = (await upstream.text()).slice(0, 100_000);
    const webvtt = track.format === "srt" ? convertSrtToVtt(content) : validateVtt(content);
    res.setHeader("Content-Type", "text/vtt; charset=utf-8");
    res.setHeader("Cache-Control", "private, no-store");
    res.send(webvtt);
  } catch {
    res.status(502).json({ error: "Subtitle track unavailable." });
  }
});

export default router;
