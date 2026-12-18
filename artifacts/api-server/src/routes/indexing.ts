import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAuth, requireOwner, type AuthenticatedRequest } from "../lib/auth";
import {
  registerChannel,
  getAllChannels,
  getChannelById,
  setChannelEnabled,
  deleteChannel,
  createIndexingJob,
  getIndexingJob,
  getIndexingJobs,
  pauseIndexingJob,
  resumeIndexingJob,
  retryIndexingJob,
  cancelIndexingJob,
  recoverStaleIndexingJobs,
  updateChannel,
} from "@workspace/db/mongo";

const router: IRouter = Router();
const telegramIdSchema = z.string().regex(/^[-]?\d{5,30}$/);
const channelCreateSchema = z.object({
  telegramChatId: telegramIdSchema.optional(),
  telegramChannelId: telegramIdSchema.optional(),
  username: z.string().trim().max(100).optional(),
  title: z.string().trim().min(1).max(300),
  description: z.string().trim().max(2000).optional(),
  enabled: z.boolean().optional(),
}).refine((value) => value.telegramChatId || value.telegramChannelId, {
  message: "telegramChatId or telegramChannelId is required.",
});

router.get("/channels", requireAuth, requireOwner, async (_req, res) => {
  res.json({ channels: await getAllChannels() });
});

router.post("/channels", requireAuth, requireOwner, async (req: AuthenticatedRequest, res) => {
  const parsed = channelCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid channel data.", details: parsed.error.flatten() });
    return;
  }
  const data = parsed.data;
  const channelId = data.telegramChatId || data.telegramChannelId!;
  const channel = await registerChannel({
    telegramChatId: channelId,
    telegramChannelId: channelId,
    username: data.username || null,
    title: data.title,
    description: data.description || null,
    enabled: data.enabled !== false,
    indexingEnabled: data.enabled !== false,
    channelType: "channel",
  });
  res.status(201).json({ channel });
});

router.get("/channels/:id", requireAuth, requireOwner, async (req, res) => {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  const channel = await getChannelById(id);
  if (!channel) {
    res.status(404).json({ error: "Channel not found." });
    return;
  }
  res.json({ channel });
});

router.patch("/channels/:id", requireAuth, requireOwner, async (req, res) => {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  const parsed = z.object({
    title: z.string().trim().min(1).max(300).optional(),
    username: z.string().trim().max(100).nullable().optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    enabled: z.boolean().optional(),
  }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid channel update." });
    return;
  }
  if (parsed.data.enabled !== undefined) {
    const channel = await setChannelEnabled(id, parsed.data.enabled);
    if (!channel) {
      res.status(404).json({ error: "Channel not found." });
      return;
    }
  }
  const channel = await updateChannel(id, {
    ...parsed.data,
    updatedAt: new Date(),
  });
  if (!channel) {
    res.status(404).json({ error: "Channel not found." });
    return;
  }
  res.json({ channel });
});

router.delete("/channels/:id", requireAuth, requireOwner, async (req, res) => {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  res.json({ deleted: await deleteChannel(id) });
});

router.post(["/scan", "/sync"], requireAuth, requireOwner, async (req, res) => {
  const channelId = typeof req.body?.channelId === "string" ? req.body.channelId : "";
  if (!channelId) {
    res.status(400).json({ error: "channelId is required." });
    return;
  }
  const channel = await getChannelById(channelId);
  if (!channel) {
    res.status(404).json({ error: "Channel not found." });
    return;
  }
  if (channel.enabled !== true || channel.indexingEnabled === false) {
    res.status(409).json({ error: "Channel is not approved or is disabled for indexing." });
    return;
  }
  const job = await createIndexingJob({
    channelId,
    jobType: req.path === "/sync" ? "sync" : "full",
    status: "queued",
    startingMessageId: req.path === "/sync" ? channel.lastProcessedMessageId || null : null,
    currentMessageId: channel.lastProcessedMessageId || null,
    totalProcessedMessages: 0,
    discoveredMediaCount: 0,
    duplicateCount: 0,
    failedCount: 0,
  });
  res.status(202).json({ job });
});

router.get("/scanstatus", requireAuth, requireOwner, async (_req, res) => {
  await recoverStaleIndexingJobs();
  res.json({ jobs: await getIndexingJobs() });
});

router.post("/stopscan", requireAuth, requireOwner, async (req, res) => {
  const jobId = typeof req.body?.jobId === "string" ? req.body.jobId : "";
  if (!jobId) {
    res.status(400).json({ error: "jobId is required." });
    return;
  }
  const job = await cancelIndexingJob(jobId);
  if (!job) res.status(404).json({ error: "Indexing job not found." });
  else res.json({ job });
});

router.get("/indexing/jobs", requireAuth, requireOwner, async (_req, res) => {
  await recoverStaleIndexingJobs();
  res.json({ jobs: await getIndexingJobs() });
});

router.get("/indexing/jobs/:id", requireAuth, requireOwner, async (req, res) => {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  const job = await getIndexingJob(id);
  if (!job) res.status(404).json({ error: "Indexing job not found." });
  else res.json({ job });
});

router.post("/indexing/jobs/:id/pause", requireAuth, requireOwner, async (req, res) => {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  const job = await pauseIndexingJob(id);
  if (!job) res.status(404).json({ error: "Indexing job not found." });
  else res.json({ job });
});

router.post("/indexing/jobs/:id/resume", requireAuth, requireOwner, async (req, res) => {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  const job = await resumeIndexingJob(id);
  if (!job) res.status(404).json({ error: "Indexing job not found." });
  else res.json({ job });
});

router.post("/indexing/jobs/:id/retry", requireAuth, requireOwner, async (req, res) => {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  const job = await retryIndexingJob(id);
  if (!job) res.status(404).json({ error: "Indexing job not found." });
  else res.json({ job });
});

router.post("/indexing/jobs/:id/cancel", requireAuth, requireOwner, async (req, res) => {
  const id = typeof req.params.id === "string" ? req.params.id : "";
  const job = await cancelIndexingJob(id);
  if (!job) res.status(404).json({ error: "Indexing job not found." });
  else res.json({ job });
});

export default router;
