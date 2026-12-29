/**
 * CF-bypass HTTP client using wreq-js (Rust-native TLS fingerprint impersonation).
 *
 * Uses the same Webshare proxy pool as FZBypassBot via PROXY_URL env var.
 * Format: "ip:port:user:pass,ip:port:user:pass,..."
 *
 * Falls back to no proxy if PROXY_URL is not configured (useful in dev).
 * Returns null if the page is a CF challenge (Just a moment...).
 */

import { get as wreqGet } from "wreq-js";
import { logger } from "./logger";

const IMPERSONATE = "chrome136";
const CF_TIMEOUT_MS = 20_000;
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";

// Parse PROXY_URL env var — "ip:port:user:pass,..." format used by FZBypassBot
function parseProxies(): string[] {
  const raw = (process.env.PROXY_URL ?? "").replace(/^"|"$/g, "").trim();
  if (!raw) return [];
  return raw
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const parts = p.split(":");
      if (parts.length !== 4) return null;
      const [host, port, user, pass] = parts;
      return `http://${user}:${pass}@${host}:${port}`;
    })
    .filter((p): p is string => p !== null);
}

const PROXIES = parseProxies();
let proxyIndex = 0;

function nextProxy(): string | undefined {
  if (!PROXIES.length) return undefined;
  const proxy = PROXIES[proxyIndex % PROXIES.length];
  proxyIndex++;
  return proxy;
}

function isCfChallenge(html: string): boolean {
  return (
    html.includes("Just a moment") ||
    html.includes("Checking your browser") ||
    html.includes("challenge-platform") ||
    html.includes("cf-browser-verification")
  );
}

export interface CfFetchResult {
  ok: boolean;
  status: number;
  text: string;
  url: string;
}

/**
 * Fetch a CF-protected URL using wreq-js Chrome 136 TLS impersonation.
 * Rotates through the Webshare proxy pool on failure.
 * Returns null if all proxies fail or all return a CF challenge.
 */
export async function cfFetch(
  url: string,
  opts: { maxAttempts?: number; signal?: AbortSignal } = {},
): Promise<CfFetchResult | null> {
  const maxAttempts = Math.min(opts.maxAttempts ?? 3, Math.max(1, PROXIES.length || 1));
  const headers = {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
  };

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (opts.signal?.aborted) return null;
    const proxy = nextProxy();
    try {
      const r = await wreqGet(url, {
        impersonate: IMPERSONATE,
        ...(proxy ? { proxy } : {}),
        headers,
        timeout: CF_TIMEOUT_MS,
      } as Parameters<typeof wreqGet>[1]);

      const text = await r.text();

      if (isCfChallenge(text)) {
        logger.debug({ url, attempt, proxy: proxy ? "set" : "none" }, "[cfFetch] CF challenge — trying next proxy");
        continue;
      }

      return { ok: r.status >= 200 && r.status < 400, status: r.status, text, url };
    } catch (err) {
      logger.debug(
        { url, attempt, proxy: proxy ? "set" : "none", err: (err as Error).message },
        "[cfFetch] request failed",
      );
    }
  }

  return null;
}

/** True if PROXY_URL is configured and wreq-js is available. */
export function cfFetchConfigured(): boolean {
  return PROXIES.length > 0;
}
