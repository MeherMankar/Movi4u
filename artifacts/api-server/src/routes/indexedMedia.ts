import { Router, type IRouter } from "express";
import { getIndexedMedia, suggestIndexedMedia } from "@workspace/db/mongo";

const router: IRouter = Router();

router.get("/indexed-media", async (req, res) => {
  const type   = typeof req.query.type  === "string" ? req.query.type  : "";
  const query  = typeof req.query.query === "string" ? req.query.query : "";
  const page   = typeof req.query.page  === "string" ? Math.max(1, Number(req.query.page) || 1) : 1;
  const limit  = typeof req.query.limit === "string" ? Math.min(100, Math.max(1, Number(req.query.limit) || 20)) : 20;

  try {
    const result = await getIndexedMedia({
      type,
      query,
      page,
      limit,
      quality: typeof req.query.quality === "string" ? req.query.quality : "",
      language: typeof req.query.language === "string" ? req.query.language : "",
      year: typeof req.query.year === "string" ? req.query.year : "",
      season: typeof req.query.season === "string" ? req.query.season : "",
      episode: typeof req.query.episode === "string" ? req.query.episode : "",
      sourceType: typeof req.query.sourceType === "string" ? req.query.sourceType : "",
      releaseType: typeof req.query.releaseType === "string" ? req.query.releaseType : "",
    });
    res.json(result);
  } catch (err) {
    console.error("[indexed-media]", err);
    res.status(502).json({ error: "Could not load indexed media." });
  }
});

router.get("/indexed-media/suggestions", async (req, res) => {
  const query = typeof req.query.query === "string" ? req.query.query.trim() : "";
  if (query.length > 120) {
    res.status(400).json({ error: "query must be 120 characters or fewer." });
    return;
  }
  try {
    res.json({ suggestions: await suggestIndexedMedia(query, 10) });
  } catch (err) {
    console.error("[indexed-media/suggestions]", err);
    res.status(502).json({ error: "Could not load search suggestions." });
  }
});

export default router;
