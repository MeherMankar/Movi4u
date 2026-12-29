import { BypassLink, BypassResponse } from "../bypassClient";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36";
const SCRAPE_TIMEOUT_MS = 20_000;
const QUALITY_RE = /\b(?:2160p|4k|1440p|1080p|720p|480p|360p)\b/i;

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

export async function scrapeVegamoviez(url: string): Promise<BypassResponse> {
  let html: string;
  const ownController = new AbortController();
  const ownTimer = setTimeout(() => ownController.abort(new Error("vegamoviez request timed out.")), SCRAPE_TIMEOUT_MS);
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
    if (!res.ok) {
      return { success: false, error: `vegamoviez: HTTP ${res.status}`, errorCode: "vegamoviez_error" };
    }
    html = await res.text();
  } catch (err) {
    return { success: false, error: `vegamoviez: ${(err as Error).message}`, errorCode: "vegamoviez_error" };
  } finally {
    clearTimeout(ownTimer);
  }

  // Walk the HTML looking for h1/h5 headings followed by anchors whose href contains "nexdrive".
  // We scan tag by tag using a regex rather than a full HTML parser.
  const tagRe = /<(h1|h5|a)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  const links: BypassLink[] = [];
  let currentHeading = "Download Links";
  let m: RegExpExecArray | null;

  while ((m = tagRe.exec(html)) !== null) {
    const tag = m[1].toLowerCase();
    const attrs = m[2];
    const inner = m[3];

    if (tag === "h1" || tag === "h5") {
      const text = inner.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
      if (text) currentHeading = text;
    } else if (tag === "a") {
      // Extract href
      const hrefM = /\bhref=["']([^"']+)["']/i.exec(attrs);
      if (!hrefM) continue;
      const href = hrefM[1];
      if (!href.startsWith("http")) continue;
      try {
        if (!isDdlLink(href)) continue;
      } catch { continue; }

      const anchorText = inner.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
      const label = anchorText || currentHeading;
      const quality = currentHeading.match(QUALITY_RE)?.[0] ?? label.match(QUALITY_RE)?.[0] ?? undefined;

      links.push({ url: href, name: label, quality });
    }
  }

  if (links.length === 0) {
    return { success: false, error: "vegamoviez: no download links found on page", errorCode: "vegamoviez_error" };
  }

  return { success: true, service: "vegamoviez", links, executionTime: "" };
}
