import { Router, type IRouter } from "express";
import { z } from "zod";
import { convertSrtToVtt, validateVtt } from "../lib/subtitles";

const router: IRouter = Router();

const subtitleSchema = z.object({
  format: z.enum(["srt", "vtt"]),
  content: z.string().min(1).max(100_000),
  language: z.string().trim().min(2).max(20).optional(),
  label: z.string().trim().max(100).optional(),
});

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

export default router;
