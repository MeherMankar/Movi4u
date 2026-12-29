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

export async function scrapeLinkshub(url: string): Promise<BypassResponse> {
  let html: string;
  const ownController = new AbortController();
  const ownTimer = setTimeout(() => ownController.abort(new Error("linkshub request timed out.")), SCRAPE_TIMEOUT_MS);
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
      return { success: false, error: "linkshub: page not found", errorCode: "linkshub_error" };
    }
    if (!res.ok) {
      return { success: false, error: `linkshub: HTTP ${res.status}`, errorCode: "linkshub_error" };
    }
    html = await res.text();
  } catch (err) {
    return { success: false, error: `linkshub: ${(err as Error).message}`, errorCode: "linkshub_error" };
  } finally {
    clearTimeout(ownTimer);
  }

  const links: BypassLink[] = [];
  const seen = new Set<string>();
  const hrefRe = /<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;

  while ((m = hrefRe.exec(html)) !== null) {
    const href = m[1].replace(/&amp;/gi, "&");
    if (!href.startsWith("http")) continue;
    if (seen.has(href)) continue;
    if (!isDdlLink(href)) continue;
    seen.add(href);
    const anchorText = m[2].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    links.push({ url: href, name: anchorText || undefined });
  }

  if (links.length === 0) {
    return { success: false, error: "linkshub: no download links found on page", errorCode: "linkshub_error" };
  }

  return { success: true, service: "linkshub", links, executionTime: "" };
}
