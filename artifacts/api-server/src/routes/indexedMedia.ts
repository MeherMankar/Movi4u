import { Router, type IRouter } from "express";
import { getIndexedMedia } from "@workspace/db/mongo";

const router: IRouter = Router();

router.get("/indexed-media", async (req, res) => {
  const type   = typeof req.query.type  === "string" ? req.query.type  : "";
  const query  = typeof req.query.query === "string" ? req.query.query : "";
  const page   = typeof req.query.page  === "string" ? Math.max(1, Number(req.query.page) || 1) : 1;
  const limit  = typeof req.query.limit === "string" ? Math.min(100, Math.max(1, Number(req.query.limit) || 20)) : 20;

  try {
    const result = await getIndexedMedia({ type, query, page, limit });
    res.json(result);
  } catch (err) {
    console.error("[indexed-media]", err);
    res.status(502).json({ error: "Could not load indexed media." });
  }
});

export default router;
