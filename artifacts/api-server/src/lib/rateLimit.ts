import type { NextFunction, Request, Response } from "express";
import { consumeSharedRateLimit } from "./redisCache";

interface RateBucket {
  count: number;
  resetAt: number;
}

export function createRateLimiter(options: {
  windowMs: number;
  limit: number;
  name: string;
}) {
  const buckets = new Map<string, RateBucket>();
  const cleanupEvery = 100;
  let requests = 0;

  return async (req: Request, res: Response, next: NextFunction) => {
    if (req.headers.range) {
      next();
      return;
    }
    if (req.method === "HEAD" && req.path.includes("/telegram/stream/")) {
      next();
      return;
    }
    const key = `${req.ip}:${req.path}`;
    const now = Date.now();
    let count: number;
    let resetAt: number;
    try {
      const shared = await consumeSharedRateLimit(key, options.windowMs, options.limit);
      count = shared.count;
      resetAt = shared.resetAt;
    } catch {
      let bucket = buckets.get(key);
      if (!bucket || bucket.resetAt <= now) {
        bucket = { count: 0, resetAt: now + options.windowMs };
        buckets.set(key, bucket);
      }
      bucket.count++;
      count = bucket.count;
      resetAt = bucket.resetAt;
    }

    let bucket = buckets.get(key);
    if (!bucket) {
      buckets.set(key, { count, resetAt });
    }

    requests++;
    if (requests % cleanupEvery === 0) {
      for (const [bucketKey, value] of buckets) {
        if (value.resetAt <= now) buckets.delete(bucketKey);
      }
    }

    res.setHeader("X-RateLimit-Limit", String(options.limit));
    res.setHeader("X-RateLimit-Remaining", String(Math.max(0, options.limit - count)));
    res.setHeader("X-RateLimit-Reset", String(Math.ceil(resetAt / 1000)));
    if (count > options.limit) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil((resetAt - now) / 1000))));
      res.status(429).json({ error: "Too many requests.", limit: options.name });
      return;
    }
    next();
  };
}
