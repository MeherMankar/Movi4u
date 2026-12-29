import { BypassLink, BypassResponse } from "../bypassClient";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";
const SCRAPE_TIMEOUT_MS = 20_000;
const QUALITY_RE = /\b(?:2160p|4k|1440p|1080p|720p|480p|360p)\b/i;

const DDL_HOST_LABELS = new Set([
  "linkshub", "hblinks", "katlinks", "sharespark", "multicloudlinks",
  "hubcloud", "gdflix", "nexdrive", "filebee", "filepress",
  "hubdrive", "katdrive", "drivefire", "drivehub", "uploadhub",
  "gdtot", "appurl", "extralink", "buzzheavier", "vikingfile",
  "pixeldrain", "fuckingfast", "filesdl",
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

export async function scrapeBollyflix(url: string): Promise<BypassResponse> {
  let html: string;
  const ownController = new AbortController();
  const ownTimer = setTimeout(() => ownController.abort(new Error("bollyflix request timed out.")), SCRAPE_TIMEOUT_MS);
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
      return { success: false, error: "bollyflix: page not found", errorCode: "bollyflix_error" };
    }
    if (!res.ok) {
      return { success: false, error: `bollyflix: HTTP ${res.status}`, errorCode: "bollyflix_error" };
    }
    html = await res.text();
  } catch (err) {
    return { success: false, error: `bollyflix: ${(err as Error).message}`, errorCode: "bollyflix_error" };
  } finally {
    clearTimeout(ownTimer);
  }

  const links: BypassLink[] = [];
  const seen = new Set<string>();
  let currentHeading = "Download Links";

  const tagRe = /<(h2|h3|h4|strong|a)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  let m: RegExpExecArray | null;

  while ((m = tagRe.exec(html)) !== null) {
    const tag = m[1].toLowerCase();
    const attrs = m[2];
    const inner = m[3];

    if (tag === "h2" || tag === "h3" || tag === "h4") {
      const text = inner.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
      if (text) currentHeading = text;
    } else if (tag === "strong") {
      const text = inner.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
      if (/480P|720P|1080P|2160P|4K|DOWNLOAD/i.test(text)) {
        currentHeading = text;
      }
    } else if (tag === "a") {
      const hrefM = /\bhref=["']([^"']+)["']/i.exec(attrs);
      if (!hrefM) continue;
      const href = hrefM[1].replace(/&amp;/gi, "&");
      if (!href.startsWith("http")) continue;
      if (!isDdlLink(href)) continue;
      if (seen.has(href)) continue;
      seen.add(href);
      const anchorText = inner.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
      const quality = QUALITY_RE.exec(currentHeading)?.[0] ?? undefined;
      links.push({ url: href, name: anchorText || currentHeading, quality });
    }
  }

  if (links.length === 0) {
    return { success: false, error: "bollyflix: no supported download links found", errorCode: "bollyflix_error" };
  }

  return { success: true, service: "bollyflix", links, executionTime: "" };
}
