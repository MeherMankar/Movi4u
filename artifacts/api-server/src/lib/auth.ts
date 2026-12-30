import type { NextFunction, Request, Response } from "express";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import bcrypt from "bcryptjs";
import {
  upsertUser,
  getUserByEmail,
  getUserById,
  createAuthSession,
  getAuthSession,
  touchAuthSession,
  revokeAuthSession,
} from "@workspace/db/mongo";

export interface AuthUser {
  id: string;
  email: string;
  role: "owner" | "user";
}

export interface AuthenticatedRequest extends Request {
  authUser?: AuthUser;
  sessionTokenHash?: string;
  csrfTokenHash?: string;
}

const SESSION_COOKIE = "movi4u_session";
const CSRF_COOKIE = "movi4u_csrf";

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

function cookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: process.env.NODE_ENV === "production" ? "none" as const : "strict" as const,
    path: "/",
    maxAge,
  };
}

export async function bootstrapOwner() {
  const email = process.env.AUTH_OWNER_EMAIL?.trim().toLowerCase();
  const passwordHash = process.env.AUTH_OWNER_PASSWORD_HASH;
  if (!email && !passwordHash) return null;
  if (!email || !passwordHash) throw new Error("AUTH_OWNER_EMAIL and AUTH_OWNER_PASSWORD_HASH must be configured together.");
  if (!passwordHash.startsWith("$2")) throw new Error("AUTH_OWNER_PASSWORD_HASH must be a bcrypt hash.");
  const user = await upsertUser({ email, passwordHash, role: "owner" });
  return user as unknown as AuthUser | null;
}

export async function login(email: string, password: string) {
  const normalizedEmail = email.trim().toLowerCase();
  const user = await getUserByEmail(normalizedEmail);
  if (!user || typeof user.passwordHash !== "string") return null;
  if (user.status === "suspended") return null;
  if (!await bcrypt.compare(password, user.passwordHash)) return null;

  const sessionTtl = Number(process.env.SESSION_TTL_SECONDS || 604800);
  if (!Number.isSafeInteger(sessionTtl) || sessionTtl < 300 || sessionTtl > 604800) {
    throw new Error("Invalid SESSION_TTL_SECONDS value.");
  }
  const token = randomBytes(32).toString("base64url");
  const csrfToken = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + sessionTtl * 1000);
  await createAuthSession({
    tokenHash: sha256(token),
    csrfHash: sha256(csrfToken),
    userId: String(user.id),
    role: user.role,
    expiresAt,
  });
  return { token, csrfToken, expiresAt, user: { id: String(user.id), email: normalizedEmail, role: user.role as "owner" | "user" } };
}

export function setAuthCookies(res: Response, token: string, csrfToken: string, maxAge: number) {
  res.cookie(SESSION_COOKIE, token, cookieOptions(maxAge));
  res.cookie(CSRF_COOKIE, csrfToken, {
    ...cookieOptions(maxAge),
    httpOnly: false,
  });
}

function refreshAuthCookies(res: Response, token: string, csrfToken: string, maxAge: number) {
  res.cookie(SESSION_COOKIE, token, cookieOptions(maxAge));
  if (csrfToken) {
    res.cookie(CSRF_COOKIE, csrfToken, {
      ...cookieOptions(maxAge),
      httpOnly: false,
    });
  }
}

async function renewAuthSession(req: AuthenticatedRequest, res: Response, token: string, tokenHash: string, csrfToken: string) {
  const sessionTtl = Number(process.env.SESSION_TTL_SECONDS || 604800);
  const expiresAt = new Date(Date.now() + sessionTtl * 1000);
  await touchAuthSession(tokenHash, expiresAt);
  refreshAuthCookies(res, token, csrfToken, sessionTtl * 1000);
}

export async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const token = typeof req.cookies?.[SESSION_COOKIE] === "string" ? req.cookies[SESSION_COOKIE] : "";
  if (!token) {
    res.status(401).json({ error: "Authentication required." });
    return;
  }
  const tokenHash = sha256(token);
  const session = await getAuthSession(tokenHash);
  if (!session) {
    res.status(401).json({ error: "Session expired or revoked." });
    return;
  }

  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
    const csrfToken = typeof req.headers["x-csrf-token"] === "string"
      ? req.headers["x-csrf-token"]
      : typeof req.cookies?.[CSRF_COOKIE] === "string"
        ? req.cookies[CSRF_COOKIE]
        : "";
    if (!csrfToken) {
      res.status(403).json({ error: "CSRF token required." });
      return;
    }
    const csrfHash = sha256(csrfToken);
    const actual = Buffer.from(csrfHash);
    const expected = Buffer.from(String(session.csrfHash));
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      res.status(403).json({ error: "Invalid CSRF token." });
      return;
    }
  }

  const user = await getUserById(String(session.userId));
  if (!user || typeof user.email !== "string" || user.status === "suspended") {
    await revokeAuthSession(tokenHash);
    res.status(401).json({ error: "User account unavailable." });
    return;
  }
  req.authUser = {
    id: String(user.id),
    email: user.email,
    role: user.role === "owner" ? "owner" : "user",
  };
  req.sessionTokenHash = tokenHash;
  await renewAuthSession(req, res, token, tokenHash, typeof req.cookies?.[CSRF_COOKIE] === "string" ? req.cookies[CSRF_COOKIE] : "");
  next();
}

export async function optionalAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const token = typeof req.cookies?.[SESSION_COOKIE] === "string" ? req.cookies[SESSION_COOKIE] : "";
  if (!token) {
    next();
    return;
  }
  const tokenHash = sha256(token);
  const session = await getAuthSession(tokenHash);
  if (!session) {
    next();
    return;
  }

  if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
    const csrfToken = typeof req.headers["x-csrf-token"] === "string"
      ? req.headers["x-csrf-token"]
      : typeof req.cookies?.[CSRF_COOKIE] === "string"
        ? req.cookies[CSRF_COOKIE]
        : "";
    if (!csrfToken) {
      res.status(403).json({ error: "CSRF token required." });
      return;
    }
    const csrfHash = sha256(csrfToken);
    const actual = Buffer.from(csrfHash);
    const expected = Buffer.from(String(session.csrfHash));
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      res.status(403).json({ error: "Invalid CSRF token." });
      return;
    }
  }

  const user = await getUserById(String(session.userId));
  if (user && typeof user.email === "string" && user.status !== "suspended") {
    req.authUser = {
      id: String(user.id),
      email: user.email,
      role: user.role === "owner" ? "owner" : "user",
    };
    req.sessionTokenHash = tokenHash;
    await renewAuthSession(req, res, token, tokenHash, typeof req.cookies?.[CSRF_COOKIE] === "string" ? req.cookies[CSRF_COOKIE] : "");
  }
  next();
}

export function requireOwner(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (req.authUser?.role !== "owner") {
    res.status(403).json({ error: "Owner permission required." });
    return;
  }
  next();
}

export async function clearAuthSession(req: AuthenticatedRequest, res: Response) {
  const token = typeof req.cookies?.[SESSION_COOKIE] === "string" ? req.cookies[SESSION_COOKIE] : "";
  if (token) await revokeAuthSession(sha256(token));
  res.clearCookie(SESSION_COOKIE, cookieOptions(0));
  res.clearCookie(CSRF_COOKIE, { ...cookieOptions(0), httpOnly: false });
  res.json({ status: "logged_out" });
}
