/**
 * Drivehub (new3.drivehub.dad and mirrors) inline scraper — uses wreq-js CF bypass.
 *
 * Drivehub is an intermediate DDL provider. Each file page has download buttons
 * pointing to CDN URLs (R2, fuckingfast, pixeldrain, etc.).
 *
 * Page structure:
 *   - Title from <title> or og:title
 *   - Download buttons as <a> anchors pointing to CDN hosts
 *   - May also contain iframe embed pages (nexdrive, hubcloud etc.)
 */

import { cfFetch } from "../cfFetch";
import type { BypassLink, BypassResponse } from "../bypassClient";

// CDN and storage hosts that are final download destinations
const CDN_HOST_PATTERNS = [
  /\.r2\.cloudflarestorage\.com$/,
  /\.r2\.dev$/,
  /\.workers\.dev$/,
  /^cdn\d*\.pixeldrain\./,
  /^(?:ts\.|dl\.)?fuckingfast\.net$/,
  /^ts\.buzzheavier\.com$/,
  /multi2download\.store$/,
  /\.googleusercontent\.com$/,
  /storage\.googleapis\.com$/,
  /^pub-[a-f0-9]+\.r2\.dev$/,
];

// Intermediate DDL providers also found on drivehub pages
const DDL_HOST_LABELS = new Set([
  "nexdrive", "hubcloud", "gdflix", "filepress", "filebee",
  "hubdrive", "katdrive", "drivefire", "uploadhub", "pixeldrain",
]);

function isCdnOrDdlLink(url: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase();
    if (CDN_HOST_PATTERNS.some((p) => p.test(h))) return true;
    const labels = h.replace(/\.$/, "").split(".");
    return labels.length >= 2 && DDL_HOST_LABELS.has(labels[labels.length - 2]);
  } catch { return false; }
}

export async function scrapeDrivehub(url: string): Promise<BypassResponse> {
  const result = await cfFetch(url, { maxAttempts: 3 });
  if (!result) {
    return { success: false, error: "drivehub: CF fetch failed", errorCode: "drivehub_cf_failed" };
  }
  if (!result.ok) {
    return { success: false, error: `drivehub: HTTP ${result.status}`, errorCode: "drivehub_http_error" };
  }

  const html = result.text;
  const links: BypassLink[] = [];
  const seen = new Set<string>();

  // Extract title
  const title =
    html.match(/<meta\b[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i)?.[1] ||
    html.match(/<title[^>]*>([^<]+)/i)?.[1]?.replace(/\s*[-|]\s*Drivehub.*/i, "").trim() ||
    "Drivehub";

  // Extract filename from title (usually "Drivehub | Movie.2026.1080p...")
  const fileName = html.match(/<title[^>]*>([^<]+)/i)?.[1]
    ?.replace(/^[^|]+\|\s*/i, "")
    .trim();

  // Extract size from page
  const sizeMatch = html.match(/\b(\d+(?:\.\d+)?\s*(?:MB|GB|TB))\b/i)?.[1];

  // Find all anchor hrefs
  const hrefRe = /href=["']([^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = hrefRe.exec(html)) !== null) {
    const href = m[1].replace(/&amp;/gi, "&").trim();
    if (!href.startsWith("http") || seen.has(href) || !isCdnOrDdlLink(href)) continue;
    seen.add(href);
    const quality = (fileName || title).match(/\b(?:2160p|4k|1080p|720p|480p|360p)\b/i)?.[0];
    links.push({
      url: href,
      fileName: fileName || undefined,
      name: title || undefined,
      quality,
      size: sizeMatch,
    });
  }

  // Also check data-url and onclick attributes
  const dataRe = /(?:data-url|data-href)=["']([^"']+)["']/gi;
  while ((m = dataRe.exec(html)) !== null) {
    const href = m[1].replace(/&amp;/gi, "&").trim();
    if (!href.startsWith("http") || seen.has(href) || !isCdnOrDdlLink(href)) continue;
    seen.add(href);
    links.push({ url: href, fileName: fileName || undefined });
  }

  if (links.length === 0) {
    return { success: false, error: "drivehub: no CDN download links found", errorCode: "drivehub_no_links" };
  }

  return {
    success: true,
    service: "drivehub",
    title: title || undefined,
    fileName: fileName || undefined,
    fileSize: sizeMatch || undefined,
    links,
    executionTime: "",
  };
}
