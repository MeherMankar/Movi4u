import { Router, type IRouter } from "express";
import { HealthCheckResponse } from "@workspace/api-zod";
import { getMongoHealth } from "@workspace/db/mongo";

const router: IRouter = Router();

router.get("/healthz", async (_req, res) => {
  const health = await getMongoHealth();
  const data = HealthCheckResponse.parse({ status: health.connected ? "ok" : "degraded" });
  res.json(data);
});

router.get("/health", async (_req, res) => {
  const health = await getMongoHealth();
  const data = HealthCheckResponse.parse({ status: health.connected ? "ok" : "degraded" });
  res.json(data);
});

export default router;
