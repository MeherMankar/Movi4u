import { Router } from "express";

const router = Router();

router.get("/stream-proxy", (_req, res) => {
  res.status(410).json({ error: "This arbitrary URL proxy is disabled." });
});

export default router;
