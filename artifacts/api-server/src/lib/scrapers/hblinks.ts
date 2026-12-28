import { BypassLink, BypassResponse } from "../bypassClient";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";
const SCRAPE_TIMEOUT_MS = 20_000;

const SKIP_DOMAINS = [
  "hblinks.lol",
  "facebook.com",
  "twitter.com",
  "t.me",
  "instagram.com",
  "whatsapp.com",
  "google.com",
];

export async function scrapeHblinks(url: string): Promise<BypassResponse> {
  let html: string;
  const ownController = new AbortController();
  const ownTimer = setTimeout(() => ownController.abort(new Error("hblinks request timed out.")), SCRAPE_TIMEOUT_MS);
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
      return { success: false, error: "hblinks: page not found", errorCode: "hblinks_error" };
    }
    if (!res.ok) {
      return { success: false, error: `hblinks: HTTP ${res.status}`, errorCode: "hblinks_error" };
    }
    html = await res.text();
  } catch (err) {
    return { success: false, error: `hblinks: ${(err as Error).message}`, errorCode: "hblinks_error" };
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
    if (SKIP_DOMAINS.some((d) => href.includes(d))) continue;
    if (seen.has(href)) continue;
    seen.add(href);
    const anchorText = m[2].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    links.push({ url: href, name: anchorText || undefined });
  }

  if (links.length === 0) {
    return { success: false, error: "hblinks: no download links found on page", errorCode: "hblinks_error" };
  }

  return { success: true, service: "hblinks", links, executionTime: "" };
}
