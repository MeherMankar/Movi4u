import { Router } from "express";

const router = Router();

router.get("/video-proxy", async (req, res) => {
  res.status(410).json({ error: "Arbitrary direct media proxying is disabled." });
});

export default router;
