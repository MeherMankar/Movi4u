import { Router, type IRouter } from "express";
import { HealthCheckResponse } from "@workspace/api-zod";
import { getMongoHealth } from "@workspace/db/mongo";

const router: IRouter = Router();

router.get("/healthz", async (_req, res) => {
  const data = HealthCheckResponse.parse({ status: "ok" });
  res.json(data);
});

router.get("/health", async (_req, res) => {
  const data = HealthCheckResponse.parse({ status: "ok" });
  res.json(data);
});

router.get("/ready", async (_req, res) => {
  try {
    const health = await getMongoHealth();
    if (!health.connected) {
      res.status(503).json({ status: "not_ready", ready: false });
      return;
    }
    res.json({ status: "ok", ready: true });
  } catch {
    res.status(503).json({ status: "not_ready", ready: false });
  }
});


export default router;
