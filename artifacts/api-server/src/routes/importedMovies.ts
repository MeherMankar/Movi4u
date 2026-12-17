import { Router, type IRouter } from "express";

const router: IRouter = Router();

router.get("/imported-movies", (_req, res) => {
  res.status(410).json({ error: "Legacy local media playback is disabled." });
});

export default router;
