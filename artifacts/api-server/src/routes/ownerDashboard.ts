import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAuth, requireOwner, type AuthenticatedRequest } from "../lib/auth";
import {
  createAdminAuditLog,
  getAdminAuditLogs,
  getPlaybackFailures,
  getOwnerMediaCatalogue,
  getOwnerMediaSourcesPage,
  getOwnerWorkerObservability,
  getOwnerAnalyticsRange,
  getAllChannels,
  getIndexingJobs,
  getOwnerDashboardOverview,
  getOwnerUsersPage,
  revokeUserAuthSessions,
  setUserSuspended,
  cleanupOrphanedMediaReferences,
  deleteMediaItem,
  getMediaItemById,
} from "@workspace/db/mongo";
import { logger } from "../lib/logger";
import {
  MediaSourceRefreshError,
  refreshMediaSources,
} from "../lib/mediaSourceRefresh";

const router: IRouter = Router();

router.get("/owner/dashboard", requireAuth, requireOwner, async (_req, res) => {
  try {
    const [overview, channels, jobs] = await Promise.all([
      getOwnerDashboardOverview(),
      getAllChannels(),
      getIndexingJobs(20),
    ]);
    res.json({ overview, channels, jobs });
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : String(error) }, "owner dashboard overview failed");
    res.status(502).json({ error: "Dashboard data is temporarily unavailable." });
  }
});

router.get("/owner/audit", requireAuth, requireOwner, async (_req, res) => {
  try {
    res.json(await getAdminAuditLogs({
      page: typeof _req.query.page === "string" ? Number(_req.query.page) : 1,
      limit: typeof _req.query.limit === "string" ? Number(_req.query.limit) : 20,
      action: typeof _req.query.action === "string" ? _req.query.action.slice(0, 100) : "",
      actorId: typeof _req.query.actorId === "string" ? _req.query.actorId.slice(0, 100) : "",
      targetType: typeof _req.query.targetType === "string" ? _req.query.targetType.slice(0, 100) : "",
      from: typeof _req.query.from === "string" ? _req.query.from : null,
      to: typeof _req.query.to === "string" ? _req.query.to : null,
    }));
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : String(error) }, "owner audit log failed");
    res.status(502).json({ error: "Audit log is temporarily unavailable." });
  }
});

router.get("/owner/playback-failures", requireAuth, requireOwner, async (req, res) => {
  try {
    res.json(await getPlaybackFailures({
      page: typeof req.query.page === "string" ? Number(req.query.page) : 1,
      limit: typeof req.query.limit === "string" ? Number(req.query.limit) : 20,
      mediaId: typeof req.query.mediaId === "string" ? req.query.mediaId.slice(0, 100) : "",
      sourceId: typeof req.query.sourceId === "string" ? req.query.sourceId.slice(0, 100) : "",
      category: typeof req.query.category === "string" ? req.query.category.slice(0, 100) : "",
      from: typeof req.query.from === "string" ? req.query.from : null,
      to: typeof req.query.to === "string" ? req.query.to : null,
    }));
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : String(error) }, "owner playback failures failed");
    res.status(502).json({ error: "Playback failure data is temporarily unavailable." });
  }
});

router.get("/owner/media", requireAuth, requireOwner, async (req, res) => {
  try {
    res.json(await getOwnerMediaCatalogue({
      page: typeof req.query.page === "string" ? Number(req.query.page) : 1,
      limit: typeof req.query.limit === "string" ? Number(req.query.limit) : 20,
      query: typeof req.query.query === "string" ? req.query.query.slice(0, 120) : "",
      type: typeof req.query.type === "string" ? req.query.type : "",
    }));
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : String(error) }, "owner media catalogue failed");
    res.status(502).json({ error: "Media catalogue is temporarily unavailable." });
  }
});

router.get("/owner/media-sources", requireAuth, requireOwner, async (req, res) => {
  try {
    res.json(await getOwnerMediaSourcesPage({
      page: typeof req.query.page === "string" ? Number(req.query.page) : 1,
      limit: typeof req.query.limit === "string" ? Number(req.query.limit) : 20,
      mediaId: typeof req.query.mediaId === "string" ? req.query.mediaId.slice(0, 100) : "",
    }));
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : String(error) }, "owner media sources failed");
    res.status(502).json({ error: "Media source data is temporarily unavailable." });
  }
});

router.get("/owner/workers", requireAuth, requireOwner, async (_req, res) => {
  try {
    res.json(await getOwnerWorkerObservability(120000));
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : String(error) }, "owner workers failed");
    res.status(502).json({ error: "Worker status is temporarily unavailable." });
  }
});

router.get("/owner/analytics", requireAuth, requireOwner, async (req, res) => {
  const from = typeof req.query.from === "string" ? req.query.from : undefined;
  const to = typeof req.query.to === "string" ? req.query.to : undefined;
  if ((from && Number.isNaN(Date.parse(from))) || (to && Number.isNaN(Date.parse(to)))) {
    res.status(400).json({ error: "Invalid date range." });
    return;
  }
  if (from && to && Date.parse(from) > Date.parse(to)) {
    res.status(400).json({ error: "Invalid date range." });
    return;
  }
  try {
    res.json(await getOwnerAnalyticsRange({ from, to }));
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : String(error) }, "owner analytics failed");
    res.status(502).json({ error: "Analytics is temporarily unavailable." });
  }
});

router.get("/owner/users", requireAuth, requireOwner, async (req, res) => {
  const page = typeof req.query.page === "string" ? Number(req.query.page) : 1;
  const limit = typeof req.query.limit === "string" ? Number(req.query.limit) : 20;
  const query = typeof req.query.query === "string" ? req.query.query.slice(0, 120) : "";
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    res.status(400).json({ error: "Invalid pagination." });
    return;
  }
  try {
    res.json(await getOwnerUsersPage({ page, limit, query }));
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : String(error) }, "owner user listing failed");
    res.status(502).json({ error: "User data is temporarily unavailable." });
  }
});

const userActionSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

router.post("/owner/users/:id/suspend", requireAuth, requireOwner, async (req: AuthenticatedRequest, res) => {
  const parsed = userActionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid suspension request." });
  const id = String(req.params.id || "");
  if (!id || id === req.authUser?.id) return res.status(403).json({ error: "Cannot suspend the current owner." });
  try {
    const user = await setUserSuspended(id, true, parsed.data);
    if (!user) return res.status(404).json({ error: "User not found." });
    await revokeUserAuthSessions(id);
    await createAdminAuditLog({ actorId: req.authUser?.id, action: "user.suspend", targetType: "user", targetId: id, outcome: "success", metadata: { reason: parsed.data.reason || null } });
    return res.json({ user });
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : String(error) }, "owner user suspension failed");
    return res.status(502).json({ error: "Could not suspend user." });
  }
});

router.post("/owner/users/:id/reactivate", requireAuth, requireOwner, async (req: AuthenticatedRequest, res) => {
  const parsed = userActionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid reactivation request." });
  const id = String(req.params.id || "");
  if (!id) return res.status(400).json({ error: "Invalid user identifier." });
  try {
    const user = await setUserSuspended(id, false, parsed.data);
    if (!user) return res.status(404).json({ error: "User not found." });
    await createAdminAuditLog({ actorId: req.authUser?.id, action: "user.reactivate", targetType: "user", targetId: id, outcome: "success", metadata: {} });
    return res.json({ user });
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : String(error) }, "owner user reactivation failed");
    return res.status(502).json({ error: "Could not reactivate user." });
  }
});

router.post("/owner/users/:id/sessions/revoke", requireAuth, requireOwner, async (req: AuthenticatedRequest, res) => {
  const id = String(req.params.id || "");
  if (!id) return res.status(400).json({ error: "Invalid user identifier." });
  try {
    const revoked = await revokeUserAuthSessions(id);
    await createAdminAuditLog({ actorId: req.authUser?.id, action: "user.sessions.revoke", targetType: "user", targetId: id, outcome: "success", metadata: { revoked } });
    return res.json({ revoked });
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : String(error) }, "owner session revocation failed");
    return res.status(502).json({ error: "Could not revoke sessions." });
  }
});

const refreshSourcesSchema = z.object({
  force: z.boolean().default(false),
});

router.post("/owner/media/:id/refresh-sources", requireAuth, requireOwner, async (req: AuthenticatedRequest, res) => {
  const parsed = refreshSourcesSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Invalid source refresh request." });
  const id = String(req.params.id || "");
  if (!id) return res.status(400).json({ error: "Provide a media item id or TMDB id." });
  try {
    const result = await refreshMediaSources({ identifier: id, force: parsed.data.force });
    await createAdminAuditLog({
      actorId: req.authUser?.id,
      action: "media.sources.refresh",
      targetType: "media",
      targetId: result.media.id,
      outcome: "success",
      metadata: { added: result.added, skipped: result.skipped, failed: result.failed },
    });

    return res.json(result);
  } catch (error) {
    if (error instanceof MediaSourceRefreshError) {
      return res.status(error.status).json({ error: error.message });
    }
    logger.error({ err: error instanceof Error ? error.message : String(error) }, "owner media source refresh failed");
    return res.status(502).json({ error: "Could not refresh sources for this media item." });
  }
});

router.delete("/owner/media/:id", requireAuth, requireOwner, async (req: AuthenticatedRequest, res) => {
  const id = String(req.params.id || "");
  if (!id) return res.status(400).json({ error: "Media item id is required." });
  try {
    const media = await getMediaItemById(id);
    if (!media) return res.status(404).json({ error: "Media item not found." });
    const deleted = await deleteMediaItem(String(media.id));
    if (!deleted) return res.status(404).json({ error: "Media item could not be deleted." });
    await createAdminAuditLog({
      actorId: req.authUser?.id,
      action: "media.delete",
      targetType: "media",
      targetId: String(media.id),
      outcome: "success",
      metadata: {
        title: String(media.title || ""),
        tmdbId: media.tmdbId ?? null,
        mediaType: media.mediaType ?? null,
      },
    });
    return res.json({ deleted: true, mediaId: String(media.id) });
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : String(error) }, "owner media deletion failed");
    return res.status(502).json({ error: "Could not delete this media item." });
  }
});

router.post("/owner/media/references/cleanup-orphans", requireAuth, requireOwner, async (req: AuthenticatedRequest, res) => {
  try {
    const result = await cleanupOrphanedMediaReferences();
    await createAdminAuditLog({
      actorId: req.authUser?.id,
      action: "media.references.cleanup_orphans",
      targetType: "media",
      targetId: "orphans",
      outcome: "success",
      metadata: result,
    });
    res.json(result);
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : String(error) }, "orphan media reference cleanup failed");
    res.status(502).json({ error: "Could not clean orphaned media references." });
  }
});

export default router;
