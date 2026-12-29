import { BypassLink, BypassResponse } from "../bypassClient";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";
const SCRAPE_TIMEOUT_MS = 20_000;

function stripWww(host: string): string {
  return host.replace(/^www\./, "");
}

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

/** Collect all isDdlLink hrefs from an HTML string. */
function collectDdlLinks(html: string, seen: Set<string>): BypassLink[] {
  const result: BypassLink[] = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const attrs = m[1];
    const inner = m[2];
    const hrefM = /\bhref=["']([^"']+)["']/i.exec(attrs);
    if (!hrefM) continue;
    const href = hrefM[1].replace(/&amp;/gi, "&").trim();
    if (!href.startsWith("http")) continue;
    if (!isDdlLink(href)) continue;
    if (seen.has(href)) continue;
    seen.add(href);
    const anchorText = inner.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    result.push({ url: href, name: anchorText || undefined });
  }
  return result;
}

export async function scrapeFilmyfly(url: string): Promise<BypassResponse> {
  // Step 1: fetch filmyfly page
  const ownController = new AbortController();
  const ownTimer = setTimeout(() => ownController.abort(new Error("filmyfly request timed out.")), SCRAPE_TIMEOUT_MS);
  if (typeof ownTimer.unref === "function") ownTimer.unref();

  let step1Html: string;
  try {
    const res1 = await fetch(url, {
      redirect: "follow",
      headers: {
        "User-Agent": UA,
        "Accept": "text/html,application/xhtml+xml,*/*",
      },
      signal: ownController.signal,
    });
    if (!res1.ok) {
      clearTimeout(ownTimer);
      return { success: false, error: `filmyfly: HTTP ${res1.status}`, errorCode: "filmyfly_error" };
    }
    step1Html = await res1.text();
  } catch (err) {
    clearTimeout(ownTimer);
    return { success: false, error: `filmyfly: ${(err as Error).message}`, errorCode: "filmyfly_error" };
  }

  // Find the first anchor with hostname linkmake.in and /view/ in href
  let linkmakeUrl: string | undefined;
  const aRe = /<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = aRe.exec(step1Html)) !== null) {
    const href = m[1].replace(/&amp;/gi, "&").trim();
    if (!href.includes("/view/")) continue;
    try {
      const host = stripWww(new URL(href).hostname.toLowerCase());
      if (host === "linkmake.in") {
        linkmakeUrl = href;
        break;
      }
    } catch { continue; }
  }

  const seen = new Set<string>();
  let links: BypassLink[] = [];

  if (linkmakeUrl) {
    // Step 2: fetch linkmake page
    try {
      const res2 = await fetch(linkmakeUrl, {
        redirect: "follow",
        headers: {
          "User-Agent": UA,
          "Accept": "text/html,application/xhtml+xml,*/*",
        },
        signal: ownController.signal,
      });
      if (res2.ok) {
        const step2Html = await res2.text();
        links = collectDdlLinks(step2Html, seen);
      }
    } catch {
      // fall through to step1Html scan below
    }
  }

  clearTimeout(ownTimer);

  // Fallback: if no links from linkmake (or no linkmake URL), scan step1Html directly
  if (links.length === 0) {
    links = collectDdlLinks(step1Html, seen);
  }

  if (links.length === 0) {
    return { success: false, error: "filmyfly: no download links found", errorCode: "filmyfly_error" };
  }

  return { success: true, service: "filmyfly", links, executionTime: "" };
}
