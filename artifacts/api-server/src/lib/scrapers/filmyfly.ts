import { BypassLink, BypassResponse } from "../bypassClient";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";
const SCRAPE_TIMEOUT_MS = 20_000;

function stripWww(host: string): string {
  return host.replace(/^www\./, "");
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

  if (!linkmakeUrl) {
    clearTimeout(ownTimer);
    return { success: false, error: "filmyfly: linkmake URL not found", errorCode: "filmyfly_error" };
  }

  // Step 2: fetch linkmake page
  let step2Html: string;
  try {
    const res2 = await fetch(linkmakeUrl, {
      redirect: "follow",
      headers: {
        "User-Agent": UA,
        "Accept": "text/html,application/xhtml+xml,*/*",
      },
      signal: ownController.signal,
    });
    if (!res2.ok) {
      return { success: false, error: `filmyfly: linkmake HTTP ${res2.status}`, errorCode: "filmyfly_error" };
    }
    step2Html = await res2.text();
  } catch (err) {
    return { success: false, error: `filmyfly: linkmake fetch failed — ${(err as Error).message}`, errorCode: "filmyfly_error" };
  } finally {
    clearTimeout(ownTimer);
  }

  // Collect hrefs with hostname filesdl.in or *.filesdl.in
  const links: BypassLink[] = [];
  const seen = new Set<string>();
  const a2Re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m2: RegExpExecArray | null;

  while ((m2 = a2Re.exec(step2Html)) !== null) {
    const attrs = m2[1];
    const inner = m2[2];

    const hrefM = /\bhref=["']([^"']+)["']/i.exec(attrs);
    if (!hrefM) continue;
    const href = hrefM[1].replace(/&amp;/gi, "&").trim();
    if (!href.startsWith("http")) continue;

    let host: string;
    try {
      host = stripWww(new URL(href).hostname.toLowerCase());
    } catch { continue; }

    if (host !== "filesdl.in" && !host.endsWith(".filesdl.in")) continue;

    if (seen.has(href)) continue;
    seen.add(href);

    const anchorText = inner.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    links.push({ url: href, name: anchorText || undefined });
  }

  if (links.length === 0) {
    return { success: false, error: "filmyfly: no filesdl links found", errorCode: "filmyfly_error" };
  }

  return { success: true, service: "filmyfly", links, executionTime: "" };
}
