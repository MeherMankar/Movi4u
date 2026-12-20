import { Router, type IRouter } from "express";
import { getIndexedMedia, suggestIndexedMedia } from "@workspace/db/mongo";

const router: IRouter = Router();
const PUBLIC_CATALOG_CACHE = "public, max-age=20, stale-while-revalidate=60";

router.get("/indexed-media", async (req, res) => {
  const type   = typeof req.query.type  === "string" ? req.query.type  : "";
  const query  = typeof req.query.query === "string" ? req.query.query : "";
  const pageValue = typeof req.query.page === "string" ? req.query.page : "1";
  const page   = /^\d+$/.test(pageValue) ? Number(pageValue) : Number.NaN;
  const limit  = typeof req.query.limit === "string" ? Math.min(100, Math.max(1, Number(req.query.limit) || 35)) : 35;
  const year   = typeof req.query.year === "string" ? req.query.year : "";
  const season = typeof req.query.season === "string" ? req.query.season : "";
  const episode = typeof req.query.episode === "string" ? req.query.episode : "";
  const tag = typeof req.query.tag === "string" ? req.query.tag.trim() : "";

  if (type && type !== "movie" && type !== "tv") {
    res.status(400).json({ error: "Invalid media type." });
    return;
  }
  if (!Number.isSafeInteger(page) || page < 1) {
    res.status(400).json({ error: "Invalid page." });
    return;
  }
  if (year && !/^\d{4}$/.test(year)) {
    res.status(400).json({ error: "Invalid year filter." });
    return;
  }
  if (season && !/^[1-9]\d?$/.test(season)) {
    res.status(400).json({ error: "Invalid season filter." });
    return;
  }
  if (episode && !/^[1-9]\d{0,2}$/.test(episode)) {
    res.status(400).json({ error: "Invalid episode filter." });
    return;
  }
  if (tag.length > 64) {
    res.status(400).json({ error: "Tag filter must be 64 characters or fewer." });
    return;
  }

  try {
    const result = await getIndexedMedia({
      type,
      query,
      page,
      limit,
      quality: typeof req.query.quality === "string" ? req.query.quality : "",
      language: typeof req.query.language === "string" ? req.query.language : "",
      year,
      season,
      episode,
      sourceType: typeof req.query.sourceType === "string" ? req.query.sourceType : "",
      releaseType: typeof req.query.releaseType === "string" ? req.query.releaseType : "",
      tag,
    });
    res.setHeader("Cache-Control", PUBLIC_CATALOG_CACHE);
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
    const suggestions = await suggestIndexedMedia(query, 10);
    res.setHeader("Cache-Control", PUBLIC_CATALOG_CACHE);
    res.json({ suggestions });
  } catch (err) {
    console.error("[indexed-media/suggestions]", err);
    res.status(502).json({ error: "Could not load search suggestions." });
  }
});

export default router;
