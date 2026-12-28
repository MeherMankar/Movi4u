import { BypassLink, BypassResponse } from "../bypassClient";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";
const SCRAPE_TIMEOUT_MS = 20_000;

const SKIP_HOSTS = new Set([
  "t.me", "telegram.me", "telegram.dog",
  "cdn2.iconfinder.com", "challenges.cloudflare.com",
]);

function isGdflixSelfLink(host: string): boolean {
  const parts = host.toLowerCase().split(".");
  return parts.includes("gdflix") || parts.includes("goflix");
}

export async function scrapeGdflix(url: string): Promise<BypassResponse> {
  // Only handle /file/ pages; fall through for /pack/ and others
  if (!url.includes("/file/")) {
    return { success: false, error: "gdflix: pack pages not supported inline", errorCode: "gdflix_pack" };
  }

  const ownController = new AbortController();
  const ownTimer = setTimeout(() => ownController.abort(new Error("gdflix request timed out.")), SCRAPE_TIMEOUT_MS);
  if (typeof ownTimer.unref === "function") ownTimer.unref();

  let html: string;
  try {
    const res = await fetch(url, {
      redirect: "follow",
      headers: {
        "User-Agent": UA,
        "Accept": "text/html,application/xhtml+xml,*/*",
      },
      signal: ownController.signal,
    });
    if (!res.ok) {
      return { success: false, error: `gdflix: HTTP ${res.status}`, errorCode: "gdflix_no_links" };
    }
    html = await res.text();
  } catch (err) {
    return { success: false, error: `gdflix: ${(err as Error).message}`, errorCode: "gdflix_no_links" };
  } finally {
    clearTimeout(ownTimer);
  }

  if (html.includes("Just a moment")) {
    return { success: false, error: "gdflix: Cloudflare challenge detected", errorCode: "gdflix_cloudflare" };
  }

  const links: BypassLink[] = [];
  const seen = new Set<string>();
  const aRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;

  while ((m = aRe.exec(html)) !== null) {
    const attrs = m[1];
    const inner = m[2];

    const hrefM = /\bhref=["']([^"']+)["']/i.exec(attrs);
    if (!hrefM) continue;
    const href = hrefM[1].replace(/&amp;/gi, "&").trim();
    if (!href.startsWith("http")) continue;

    let host: string;
    try {
      host = new URL(href).hostname.toLowerCase();
    } catch { continue; }

    if (isGdflixSelfLink(host)) continue;
    if (SKIP_HOSTS.has(host)) continue;

    if (seen.has(href)) continue;
    seen.add(href);

    const anchorText = inner.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    const label = anchorText || (host.replace(/^www\./, "").split(".")[0]!.replace(/^\w/, (c) => c.toUpperCase()) + " Server");

    links.push({ url: href, name: label });
  }

  if (links.length === 0) {
    return { success: false, error: "gdflix: no links found", errorCode: "gdflix_no_links" };
  }

  return { success: true, service: "gdflix", links, executionTime: "" };
}
