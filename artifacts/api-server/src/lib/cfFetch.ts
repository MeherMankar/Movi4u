/**
 * CF-bypass HTTP client using wreq-js (Rust-native TLS Chrome 136 fingerprint).
 *
 * Proxies are managed by the Webshare singleton (webshare.ts):
 *   - Reads WEBSHARE_API_KEYS / WEBSHARE_API_KEY → fetches fresh proxies via API
 *   - Falls back to PROXY_URL (static ip:port:user:pass list) if API not configured
 *   - Auto-rotates on failure, bans proxies that return CF challenges
 */

import { get as wreqGet } from "wreq-js";
import { webshare } from "./webshare";
import { logger } from "./logger";

const IMPERSONATE = "chrome136";
const CF_TIMEOUT_MS = 20_000;
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";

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
 * Rotates through the Webshare proxy pool on failure or CF challenge.
 * Returns null if all attempts fail.
 */
export async function cfFetch(
  url: string,
  opts: { maxAttempts?: number; signal?: AbortSignal } = {},
): Promise<CfFetchResult | null> {
  const maxAttempts = opts.maxAttempts ?? 3;
  const headers = {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
  };

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (opts.signal?.aborted) return null;

    const proxy = await webshare.getProxy();
    try {
      const r = await wreqGet(url, {
        impersonate: IMPERSONATE,
        ...(proxy ? { proxy } : {}),
        headers,
        timeout: CF_TIMEOUT_MS,
      } as Parameters<typeof wreqGet>[1]);

      const text = await r.text();

      if (isCfChallenge(text)) {
        logger.debug({ url, attempt, proxy: proxy ? "set" : "none" }, "[cfFetch] CF challenge — banning proxy and retrying");
        // Ban this proxy — it failed the CF check
        if (proxy) webshare.banProxy(proxy);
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

/** True if Webshare API or static proxies are configured for CF bypass. */
export function cfFetchConfigured(): boolean {
  return webshare.configured;
}
