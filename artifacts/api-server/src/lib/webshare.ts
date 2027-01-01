/**
 * Webshare Proxy API client for Movi4u.
 *
 * Mirrors FZBypassBot's WebshareManager logic in TypeScript:
 *   - Reads WEBSHARE_API_KEYS (comma-separated) or WEBSHARE_API_KEY
 *   - Fetches proxy list from https://proxy.webshare.io/api/v2/proxy/list/
 *   - Caches proxies in-memory and refreshes every WEBSHARE_REFRESH_INTERVAL_MS (default 30 min)
 *   - Random-rotates across both API keys and individual proxies
 *   - Falls back to PROXY_URL (static ip:port:user:pass list) if Webshare not configured
 *   - Supports banning bad proxies (e.g. after CF challenge failures)
 */

import { logger } from "./logger";

const WEBSHARE_API_BASE = "https://proxy.webshare.io/api/v2";
const REFRESH_INTERVAL_MS = Number(process.env.WEBSHARE_REFRESH_INTERVAL_MS ?? 30 * 60 * 1000);
const WEBSHARE_MODE = process.env.WEBSHARE_MODE ?? "direct";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/136.0.0.0 Safari/537.36";

function maskKey(key: string): string {
  if (!key || key.length <= 8) return "***";
  return `${key.slice(0, 4)}...${key.slice(-4)}`;
}

/** Parse WEBSHARE_API_KEYS / WEBSHARE_API_KEY env vars → array of keys. */
function loadApiKeysFromEnv(): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();

  for (const raw of [
    process.env.WEBSHARE_API_KEYS ?? "",
    process.env.WEBSHARE_API_KEY ?? "",
  ]) {
    for (const k of raw.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean)) {
      if (!seen.has(k)) { seen.add(k); keys.push(k); }
    }
  }
  return keys;
}

/** Parse PROXY_URL fallback: "ip:port:user:pass,..." → ["http://user:pass@ip:port", ...] */
function loadStaticProxies(): string[] {
  const raw = (process.env.PROXY_URL ?? "").replace(/^"|"$/g, "").trim();
  if (!raw) return [];
  const proxies: string[] = [];
  for (const entry of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
    const parts = entry.split(":");
    if (parts.length === 4) {
      const [host, port, user, pass] = parts;
      proxies.push(`http://${user}:${pass}@${host}:${port}`);
    } else if (parts.length === 2) {
      proxies.push(`http://${entry}`);
    }
  }
  return proxies;
}

interface ProxyCache {
  proxies: string[];
  fetchedAt: number;
  cooldownUntil?: number;
  failCount: number;
}

class WebshareManager {
  private readonly apiKeys: string[];
  private readonly cache = new Map<string, ProxyCache>();
  private readonly blacklist = new Set<string>();
  private readonly staticProxies: string[];
  private refreshTimer?: ReturnType<typeof setInterval>;

  constructor() {
    this.apiKeys = loadApiKeysFromEnv();
    this.staticProxies = loadStaticProxies();

    if (this.apiKeys.length) {
      logger.info({ count: this.apiKeys.length }, "[webshare] Configured Webshare API key(s)");
      // Pre-fetch on startup (non-blocking) — but NOT during tests (no keys configured = no-op)
      void this.refreshAll();
      // Background refresh — unref'd so it doesn't prevent process exit
      this.refreshTimer = setInterval(() => { void this.refreshAll(); }, REFRESH_INTERVAL_MS);
      if (typeof this.refreshTimer.unref === "function") this.refreshTimer.unref();
    } else if (this.staticProxies.length) {
      logger.info({ count: this.staticProxies.length }, "[webshare] Using static PROXY_URL proxies");
    }
  }

  get configured(): boolean {
    return this.apiKeys.length > 0 || this.staticProxies.length > 0;
  }

  /** Fetch proxy list from Webshare API for one key. Paginates up to 1000 proxies. */
  private async fetchFromApi(apiKey: string): Promise<string[]> {
    const now = Date.now();
    const cached = this.cache.get(apiKey);
    if (cached?.cooldownUntil && now < cached.cooldownUntil) {
      return cached.proxies;
    }

    const proxies: string[] = [];
    let url: string | null = `${WEBSHARE_API_BASE}/proxy/list/?mode=${WEBSHARE_MODE}&page=1&page_size=100`;
    let pages = 0;

    try {
      while (url && pages < 10) {
        pages++;
        const res = await fetch(url, {
          headers: { "Authorization": `Token ${apiKey}`, "User-Agent": UA },
          signal: AbortSignal.timeout(12_000),
        });

        if (res.status === 401 || res.status === 403) {
          logger.error({ key: maskKey(apiKey), status: res.status }, "[webshare] API key unauthorized");
          this.cache.set(apiKey, { proxies: cached?.proxies ?? [], fetchedAt: now, cooldownUntil: now + 600_000, failCount: (cached?.failCount ?? 0) + 1 });
          return cached?.proxies ?? [];
        }
        if (res.status === 429) {
          logger.warn({ key: maskKey(apiKey) }, "[webshare] Rate limited");
          this.cache.set(apiKey, { proxies: cached?.proxies ?? [], fetchedAt: now, cooldownUntil: now + 60_000, failCount: (cached?.failCount ?? 0) + 1 });
          return cached?.proxies ?? [];
        }
        if (!res.ok) {
          logger.warn({ key: maskKey(apiKey), status: res.status }, "[webshare] API error");
          this.cache.set(apiKey, { proxies: cached?.proxies ?? [], fetchedAt: now, cooldownUntil: now + 30_000, failCount: (cached?.failCount ?? 0) + 1 });
          return cached?.proxies ?? [];
        }

        const data = await res.json() as { results?: Array<{ proxy_address?: string; port?: number; username?: string; password?: string; valid?: boolean }>; next?: string };
        for (const item of data.results ?? []) {
          if (item.valid === false) continue;
          const ip = item.proxy_address;
          const port = item.port;
          if (!ip || !port) continue;
          const proxyUrl = item.username && item.password
            ? `http://${item.username}:${item.password}@${ip}:${port}`
            : `http://${ip}:${port}`;
          proxies.push(proxyUrl);
        }
        url = data.next ?? null;
      }

      this.cache.set(apiKey, { proxies, fetchedAt: now, failCount: 0 });
      logger.info({ key: maskKey(apiKey), count: proxies.length, mode: WEBSHARE_MODE }, "[webshare] Proxies cached");
      return proxies;
    } catch (err) {
      logger.warn({ key: maskKey(apiKey), err: (err as Error).message }, "[webshare] Fetch failed");
      this.cache.set(apiKey, { proxies: cached?.proxies ?? [], fetchedAt: now, cooldownUntil: now + 30_000, failCount: (cached?.failCount ?? 0) + 1 });
      return cached?.proxies ?? [];
    }
  }

  private async getProxiesForKey(apiKey: string): Promise<string[]> {
    const now = Date.now();
    const cached = this.cache.get(apiKey);
    if (cached && now - cached.fetchedAt < REFRESH_INTERVAL_MS && cached.proxies.length > 0) {
      return cached.proxies;
    }
    return this.fetchFromApi(apiKey);
  }

  async refreshAll(): Promise<void> {
    this.blacklist.clear();
    for (const key of this.apiKeys) {
      try { await this.fetchFromApi(key); } catch { /* ignore */ }
    }
  }

  /**
   * Get a random proxy URL.
   * Uses Webshare API if configured, falls back to static PROXY_URL list.
   */
  async getProxy(): Promise<string | null> {
    if (this.apiKeys.length) {
      // Shuffle API keys for load balancing
      const shuffled = [...this.apiKeys].sort(() => Math.random() - 0.5);
      for (const key of shuffled) {
        const proxies = (await this.getProxiesForKey(key)).filter((p) => !this.blacklist.has(p));
        if (proxies.length) return proxies[Math.floor(Math.random() * proxies.length)];
      }
    }

    // Fallback: static proxy list
    if (this.staticProxies.length) {
      const available = this.staticProxies.filter((p) => !this.blacklist.has(p));
      if (available.length) return available[Math.floor(Math.random() * available.length)];
    }

    return null;
  }

  /** Ban a proxy after a CF challenge failure — won't be selected again until next refresh. */
  banProxy(proxyUrl: string): void {
    if (!proxyUrl) return;
    this.blacklist.add(proxyUrl);
    for (const [key, cached] of this.cache.entries()) {
      const before = cached.proxies.length;
      cached.proxies = cached.proxies.filter((p) => p !== proxyUrl);
      if (cached.proxies.length !== before) {
        logger.info({ key: maskKey(key), proxy: proxyUrl.split("@")[1] ?? proxyUrl }, "[webshare] Banned proxy evicted from pool");
      }
    }
  }

  stats(): Record<string, unknown> {
    const perKey: Record<string, number> = {};
    for (const [k, c] of this.cache.entries()) perKey[maskKey(k)] = c.proxies.length;
    return {
      totalKeys: this.apiKeys.length,
      staticProxies: this.staticProxies.length,
      blacklisted: this.blacklist.size,
      perKey,
    };
  }
}

/** Singleton — created once at module load. */
export const webshare = new WebshareManager();
