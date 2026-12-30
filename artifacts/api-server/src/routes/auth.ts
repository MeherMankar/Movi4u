import { Router, type IRouter } from "express";
import { z } from "zod";
import {
  clearAuthSession,
  login,
  requireAuth,
  requireOwner,
  setAuthCookies,
  type AuthenticatedRequest,
} from "../lib/auth";
import { getAllUsers, updateUserRole } from "@workspace/db/mongo";
import { createRateLimiter } from "../lib/rateLimit";

const router: IRouter = Router();
const loginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(8).max(1024),
});

const loginLimiter = createRateLimiter({
  windowMs: Number(process.env.LOGIN_RATE_WINDOW_MS || 15 * 60 * 1000),
  limit: Number(process.env.LOGIN_RATE_LIMIT || 10),
  name: "login",
});

router.post("/auth/login", loginLimiter, async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid login data." });
    return;
  }
  try {
    const result = await login(parsed.data.email, parsed.data.password);
    if (!result) {
      res.status(401).json({ error: "Invalid credentials." });
      return;
    }
    setAuthCookies(res, result.token, result.csrfToken, Number(process.env.SESSION_TTL_SECONDS || 604800) * 1000);
    res.json({ user: result.user });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : "Login failed." });
  }
});

router.post("/auth/logout", requireAuth, async (req: AuthenticatedRequest, res) => {
  await clearAuthSession(req, res);
});

router.get("/auth/me", requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({ user: req.authUser });
});

router.get("/auth/users", requireAuth, requireOwner, async (_req, res) => {
  res.json({ users: await getAllUsers() });
});

router.patch("/auth/users/:id/role", requireAuth, requireOwner, async (req: AuthenticatedRequest, res) => {
  const role = typeof req.body?.role === "string" ? req.body.role : "";
  if (!["owner", "user"].includes(role)) {
    res.status(400).json({ error: "Role must be owner or user." });
    return;
  }
  const userId = typeof req.params.id === "string" ? req.params.id : "";
  if (userId === req.authUser?.id) {
    res.status(403).json({ error: "You cannot change your own role." });
    return;
  }
  const user = await updateUserRole(userId, role as "owner" | "user");
  if (!user) {
    res.status(404).json({ error: "User not found." });
    return;
  }
  res.json({ user });
});

export default router;
