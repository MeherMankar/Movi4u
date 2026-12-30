import { createHash, randomUUID } from "node:crypto";
import { createClient } from "redis";

type RedisClient = ReturnType<typeof createClient>;

const redisUrl = process.env.REDIS_URL;
const cachePrefix = process.env.REDIS_CACHE_PREFIX || "movi4u";
const localCache = new Map<string, { expiresAt: number; value: unknown }>();
const inFlightLoads = new Map<string, Promise<unknown>>();
let redisClient: RedisClient | null = null;
let redisConnection: Promise<RedisClient | null> | null = null;
let redisRetryAt = 0;
let redisWarningLogged = false;
let localActive = 0;
const localWaiters: Array<() => void> = [];

function warnRedisUnavailable(error?: unknown) {
  if (redisWarningLogged) return;
  redisWarningLogged = true;
  console.warn(
    "[redisCache] Redis unavailable; using process-local cache.",
    error instanceof Error ? error.message : "",
  );
}

async function getRedisClient(): Promise<RedisClient | null> {
  if (!redisUrl || Date.now() < redisRetryAt) return null;
  if (redisClient?.isReady) return redisClient;
  if (redisClient) {
    redisClient.destroy();
    redisClient = null;
    redisRetryAt = Date.now() + 15_000;
    return null;
  }
  if (redisConnection) return redisConnection;

  const client = createClient({
    url: redisUrl,
    socket: { connectTimeout: 1500, reconnectStrategy: false },
  });
  client.on("error", (error) => warnRedisUnavailable(error));
  redisConnection = client
    .connect()
    .then(() => {
      redisClient = client;
      return client;
    })
    .catch((error: unknown) => {
      redisRetryAt = Date.now() + 15_000;
      warnRedisUnavailable(error);
      client.destroy();
      return null;
    })
    .finally(() => {
      redisConnection = null;
    });
  return redisConnection;
}

function getLocal<T>(key: string): { found: boolean; value?: T } {
  const entry = localCache.get(key);
  if (!entry) return { found: false };
  if (entry.expiresAt <= Date.now()) {
    localCache.delete(key);
    return { found: false };
  }
  return { found: true, value: entry.value as T };
}

function setLocal(key: string, value: unknown, ttlSeconds: number) {
  const now = Date.now();
  for (const [cacheKey, entry] of localCache) {
    if (entry.expiresAt <= now) localCache.delete(cacheKey);
  }
  while (localCache.size >= 2000) {
    const oldestKey = localCache.keys().next().value;
    if (oldestKey === undefined) break;
    localCache.delete(oldestKey);
  }
  localCache.set(key, { expiresAt: now + ttlSeconds * 1000, value });
}

export async function getCachedJson<T>(
  key: string,
): Promise<{ found: boolean; value?: T }> {
  const fullKey = `${cachePrefix}:${key}`;
  const local = getLocal<T>(fullKey);
  if (local.found) return local;

  try {
    const client = await getRedisClient();
    if (!client?.isReady) return { found: false };
    const serialized = await client.get(fullKey);
    if (serialized === null) return { found: false };
    const value = JSON.parse(serialized) as T;
    setLocal(fullKey, value, 60);
    return { found: true, value };
  } catch (error) {
    warnRedisUnavailable(error);
    return { found: false };
  }
}

export async function setCachedJson(
  key: string,
  value: unknown,
  ttlSeconds: number,
): Promise<void> {
  const fullKey = `${cachePrefix}:${key}`;
  setLocal(fullKey, value, ttlSeconds);
  try {
    const client = await getRedisClient();
    if (client?.isReady) {
      await client.set(fullKey, JSON.stringify(value), {
        EX: Math.max(1, ttlSeconds),
      });
    }
  } catch (error) {
    warnRedisUnavailable(error);
  }
}

export async function getOrSetCachedJson<T>(
  key: string,
  ttlSeconds: number,
  load: () => Promise<T>,
  shouldCache: (value: T) => boolean = () => true,
): Promise<T> {
  const cached = await getCachedJson<T>(key);
  if (cached.found) return cached.value as T;

  const pending = inFlightLoads.get(key);
  if (pending) return pending as Promise<T>;

  const request = load().then(async (value) => {
    if (shouldCache(value)) await setCachedJson(key, value, ttlSeconds);
    return value;
  });
  inFlightLoads.set(key, request);
  try {
    return await request;
  } finally {
    inFlightLoads.delete(key);
  }
}

const ACQUIRE_SLOT_SCRIPT = `
redis.call("ZREMRANGEBYSCORE", KEYS[1], "-inf", ARGV[1])
if redis.call("ZCARD", KEYS[1]) < tonumber(ARGV[2]) then
  redis.call("ZADD", KEYS[1], ARGV[3], ARGV[4])
  redis.call("PEXPIRE", KEYS[1], ARGV[5])
  return 1
end
return 0
`;

async function acquireLocalSlot(limit: number): Promise<() => void> {
  if (localActive >= limit) {
    await new Promise<void>((resolve) => localWaiters.push(resolve));
  } else {
    localActive++;
  }
  return () => {
    const next = localWaiters.shift();
    if (next) next();
    else localActive--;
  };
}

export async function withBypassConcurrencyLimit<T>(
  operation: () => Promise<T>,
): Promise<T> {
  const limit = Math.max(
    1,
    Math.min(50, Number(process.env.BYPASS_MAX_CONCURRENT) || 4),
  );
  const waitMs = Math.max(
    1000,
    Math.min(300_000, Number(process.env.BYPASS_QUEUE_TIMEOUT_MS) || 90_000),
  );
  const leaseMs = Math.max(
    130_000,
    Number(process.env.BYPASS_SLOT_LEASE_MS) || 130_000,
  );
  const client = await getRedisClient();
  if (!client?.isReady) {
    const release = await acquireLocalSlot(limit);
    try {
      return await operation();
    } finally {
      release();
    }
  }

  const key = `${cachePrefix}:bypass-slots`;
  const token = randomUUID();
  const deadline = Date.now() + waitMs;
  let pollDelay = 200;
  let acquired = false;
  try {
    while (Date.now() < deadline) {
      const now = Date.now();
      const result = await client.eval(ACQUIRE_SLOT_SCRIPT, {
        keys: [key],
        arguments: [
          String(now),
          String(limit),
          String(now + leaseMs),
          token,
          String(leaseMs),
        ],
      });
      if (Number(result) === 1) {
        acquired = true;
        return await operation();
      }
      await new Promise((resolve) =>
        setTimeout(resolve, pollDelay + Math.floor(Math.random() * 100)),
      );
      pollDelay = Math.min(1000, Math.ceil(pollDelay * 1.5));
    }
    throw new Error("Bypass queue is full; retry this link shortly.");
  } catch (error) {
    const queueExpired =
      error instanceof Error &&
      error.message === "Bypass queue is full; retry this link shortly.";
    if (!acquired && !queueExpired) {
      warnRedisUnavailable(error);
      const release = await acquireLocalSlot(limit);
      try {
        return await operation();
      } finally {
        release();
      }
    }
    throw error;
  } finally {
    if (acquired) {
      await client
        .zRem(key, token)
        .catch((error: unknown) => warnRedisUnavailable(error));
    }
  }
}

export function cacheKeyFor(namespace: string, value: string): string {
  const digest = createHash("sha256").update(value).digest("hex");
  return `${namespace}:${digest}`;
}

const localRateBuckets = new Map<string, { count: number; resetAt: number }>();

export async function consumeSharedRateLimit(
  key: string,
  windowMs: number,
  limit: number,
): Promise<{ count: number; resetAt: number }> {
  const fullKey = `${cachePrefix}:rate:${createHash("sha256").update(key).digest("hex")}`;
  const client = await getRedisClient();
  if (client?.isReady) {
    try {
      const count = await client.incr(fullKey);
      if (count === 1) await client.pExpire(fullKey, windowMs);
      const ttl = await client.pTTL(fullKey);
      return {
        count,
        resetAt: Date.now() + (ttl > 0 ? ttl : windowMs),
      };
    } catch (error) {
      warnRedisUnavailable(error);
    }
  }

  const now = Date.now();
  let bucket = localRateBuckets.get(fullKey);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + windowMs };
    localRateBuckets.set(fullKey, bucket);
  }
  bucket.count++;
  if (localRateBuckets.size > 2000) {
    for (const [bucketKey, value] of localRateBuckets) {
      if (value.resetAt <= now) localRateBuckets.delete(bucketKey);
    }
  }
  return bucket;
}
