/**
 * hdhub4u.cl inline scraper — uses wreq-js CF bypass via cfFetch.
 *
 * Page structure: WordPress post with quality-labelled sections (h3/h4/strong)
 * containing anchor buttons → DDL providers (gdflix, hubcloud, hubdrive, drivehub,
 * filepress, filebee, etc.).
 *
 * Returns all DDL links found across all quality sections.
 */

import { cfFetch } from "../cfFetch";
import type { BypassLink, BypassResponse } from "../bypassClient";

const DDL_HOST_LABELS = new Set([
  "linkshub", "hblinks", "katlinks", "sharespark", "multicloudlinks",
  "hubcloud", "gdflix", "nexdrive", "filebee", "filepress",
  "hubdrive", "katdrive", "drivefire", "drivehub", "uploadhub",
  "gdtot", "appurl", "extralink", "buzzheavier", "vikingfile",
  "pixeldrain", "fuckingfast", "filesdl",
  // Shorteners used by hdhub4u
  "greenmotors", "mdisk", "mdiskshortner",
]);

function isDdlLink(url: string): boolean {
  try {
    const labels = new URL(url).hostname.toLowerCase().replace(/\.$/, "").split(".");
    return labels.length >= 2 && DDL_HOST_LABELS.has(labels[labels.length - 2]);
  } catch { return false; }
}

// hdhub4u rotates domains — try known mirrors in order
const HDHUB4U_HOSTS = [
  "new18.hdhub4u.cl",
  "hdhub4u.cfd",
  "hdhub4u.show",
  "hdhub4u.skin",
  "hdhub4u.ms",
];

function normaliseHdhub4uUrl(url: string): string {
  try {
    const u = new URL(url);
    // Replace any hdhub4u mirror with the canonical one
    if (u.hostname.includes("hdhub4u")) {
      u.hostname = HDHUB4U_HOSTS[0];
    }
    return u.toString();
  } catch { return url; }
}

export async function scrapeHdhub4u(url: string): Promise<BypassResponse> {
  const normUrl = normaliseHdhub4uUrl(url);

  const result = await cfFetch(normUrl, { maxAttempts: 3 });
  if (!result) {
    return { success: false, error: "hdhub4u: CF fetch failed — all proxies exhausted", errorCode: "hdhub4u_cf_failed" };
  }
  if (!result.ok) {
    return { success: false, error: `hdhub4u: HTTP ${result.status}`, errorCode: "hdhub4u_http_error" };
  }

  const html = result.text;
  const links: BypassLink[] = [];
  const seen = new Set<string>();

  // Simple extraction: find all anchor tags with external URLs matching DDL hosts
  // hdhub4u wraps download links in <h3><a href="...">label</a></h3> structure
  const aTagRe = /<a\s+(?:[^>]*\s+)?href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;

  // Also track quality context from preceding h3/h4 headings
  // Build a simplified version: extract all (href, surrounding text) pairs
  const allAnchors: Array<{ href: string; text: string; pos: number }> = [];
  while ((m = aTagRe.exec(html)) !== null) {
    const href = m[1].replace(/&amp;/gi, "&").trim();
    const text = m[2].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    if (href.startsWith("http")) {
      allAnchors.push({ href, text, pos: m.index });
    }
  }

  for (const anchor of allAnchors) {
    if (seen.has(anchor.href) || !isDdlLink(anchor.href)) continue;
    // Skip watch/online/trailer buttons
    if (/\b(?:watch\s+online|watch\s+now|stream|trailer|subscribe|unsubscribe|join)\b/i.test(anchor.text)) continue;
    seen.add(anchor.href);
    // Extract quality from anchor text or look back in HTML for a heading
    const quality = anchor.text.match(/\b(?:2160p|4k|1080p|720p|480p|360p)\b/i)?.[0] ??
      html.slice(Math.max(0, anchor.pos - 200), anchor.pos).match(/\b(?:2160p|4k|1080p|720p|480p|360p)\b/i)?.[0];
    links.push({ url: anchor.href, name: anchor.text || undefined, quality });
  }

  if (links.length === 0) {
    return { success: false, error: "hdhub4u: no DDL links found on page", errorCode: "hdhub4u_no_links" };
  }

  return { success: true, service: "hdhub4u", links, executionTime: "" };
}
