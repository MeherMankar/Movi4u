import { BypassLink, BypassResponse } from "../bypassClient";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";
const SCRAPE_TIMEOUT_MS = 20_000;

const DDL_HOST_LABELS = new Set([
  "linkshub", "hblinks", "katlinks", "sharespark", "multicloudlinks",
  "hubcloud", "gdflix", "nexdrive", "filebee", "filepress",
  "hubdrive", "katdrive", "drivefire", "drivehub", "uploadhub",
  "gdtot", "appurl", "extralink", "buzzheavier", "vikingfile",
  "pixeldrain", "fuckingfast",
]);
const DIRECT_CDN_PATTERNS = ["r2.cloudflarestorage.com", "workers.dev", "cdn.pixeldrain."];
function isDdlLink(href: string): boolean {
  try {
    const host = new URL(href).hostname.toLowerCase();
    if (DIRECT_CDN_PATTERNS.some((p) => host.includes(p))) return true;
    const parts = host.replace(/^www\./, "").split(".");
    return DDL_HOST_LABELS.has(parts.length >= 2 ? parts[parts.length - 2] : parts[0]);
  } catch { return false; }
}

// For aggregator hosts that have known path prefixes, only collect links whose
// path starts with the expected prefix (avoids collecting homepage / nav links).
const DDL_PAGE_PATH_PREFIXES: Record<string, string> = {
  linkshub: "/view/",
  hblinks: "/archives/",
  katlinks: "/archives/",
  sharespark: "/view/",
  multicloudlinks: "/view/",
};

function isValidDdlPageLink(href: string): boolean {
  if (!isDdlLink(href)) return false;
  try {
    const u = new URL(href);
    const parts = u.hostname.toLowerCase().replace(/^www\./, "").split(".");
    const label = parts.length >= 2 ? parts[parts.length - 2] : parts[0];
    const prefix = DDL_PAGE_PATH_PREFIXES[label];
    if (prefix && !u.pathname.startsWith(prefix)) return false;
    return true;
  } catch { return false; }
}

const EXTRAFLIX_SUBDOMAINS = ["e16", "e15", "e14", "e13", "www"];

async function fetchWithSubdomainFallback(url: string): Promise<{ res: Response; html: string } | BypassResponse> {
  const ownController = new AbortController();
  const ownTimer = setTimeout(() => ownController.abort(new Error("extraflix request timed out.")), SCRAPE_TIMEOUT_MS);
  if (typeof ownTimer.unref === "function") ownTimer.unref();

  try {
    const res = await fetch(url, {
      redirect: "follow",
      headers: {
        "User-Agent": UA,
        "Accept": "text/html,application/xhtml+xml,*/*",
      },
      signal: ownController.signal,
    });

    if (res.status === 404) {
      // Try subdomain fallback
      let parsed: URL;
      try { parsed = new URL(url); } catch {
        return { success: false, error: "extraflix: page not found", errorCode: "extraflix_error" };
      }
      const path = parsed.pathname + parsed.search + parsed.hash;
      for (const sub of EXTRAFLIX_SUBDOMAINS) {
        const fallbackUrl = `${parsed.protocol}//${sub}.extraflix.mobi${path}`;
        if (fallbackUrl === url) continue;
        try {
          const fallbackController = new AbortController();
          const fallbackTimer = setTimeout(() => fallbackController.abort(new Error("extraflix fallback timed out.")), SCRAPE_TIMEOUT_MS);
          if (typeof fallbackTimer.unref === "function") fallbackTimer.unref();
          let fallbackRes: Response;
          try {
            fallbackRes = await fetch(fallbackUrl, {
              redirect: "follow",
              headers: { "User-Agent": UA, "Accept": "text/html,application/xhtml+xml,*/*" },
              signal: fallbackController.signal,
            });
          } finally {
            clearTimeout(fallbackTimer);
          }
          if (fallbackRes.ok) {
            const html = await fallbackRes.text();
            return { res: fallbackRes, html };
          }
        } catch { /* try next subdomain */ }
      }
      return { success: false, error: "extraflix: page not found", errorCode: "extraflix_error" };
    }

    if (!res.ok) {
      return { success: false, error: `extraflix: HTTP ${res.status}`, errorCode: "extraflix_error" };
    }

    const html = await res.text();
    return { res, html };
  } catch (err) {
    return { success: false, error: `extraflix: ${(err as Error).message}`, errorCode: "extraflix_error" };
  } finally {
    clearTimeout(ownTimer);
  }
}

export async function scrapeExtraflix(url: string): Promise<BypassResponse> {
  const fetched = await fetchWithSubdomainFallback(url);
  if ("success" in fetched && !fetched.success) return fetched as BypassResponse;
  const { html } = fetched as { res: Response; html: string };

  const links: BypassLink[] = [];
  const seen = new Set<string>();

  // Track quality context from surrounding headings
  let currentQuality: string | undefined;
  const headingRe = /<(h1|h2|h3|h4|h5|h6|strong)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  const anchorRe = /<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;

  // Interleave heading and anchor scanning by processing the HTML sequentially
  const tagRe = /<(h1|h2|h3|h4|h5|h6|strong|a)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  void headingRe; void anchorRe; // used below via tagRe
  let m: RegExpExecArray | null;

  while ((m = tagRe.exec(html)) !== null) {
    const tag = m[1].toLowerCase();
    const attrs = m[2];
    const inner = m[3];

    if (tag === "h1" || tag === "h2" || tag === "h3" || tag === "h4" || tag === "h5" || tag === "h6" || tag === "strong") {
      const text = inner.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
      const qMatch = text.match(/\b(?:2160p|4k|1440p|1080p|720p|480p|360p)\b/i);
      if (qMatch) currentQuality = qMatch[0];
    } else if (tag === "a") {
      const hrefM = /\bhref=["']([^"']+)["']/i.exec(attrs);
      if (!hrefM) continue;
      const href = hrefM[1].replace(/&amp;/gi, "&");
      if (!href.startsWith("http")) continue;
      if (seen.has(href)) continue;
      if (!isValidDdlPageLink(href)) continue;
      seen.add(href);
      const anchorText = inner.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
      links.push({ url: href, name: anchorText || undefined, quality: currentQuality });
    }
  }

  if (links.length === 0) {
    return { success: false, error: "extraflix: no DDL download pages found on this post", errorCode: "extraflix_error" };
  }

  return { success: true, service: "extraflix", links, executionTime: "" };
}
