import { BypassResponse } from "./bypassClient";
import { scrapeVegamoviez } from "./scrapers/vegamoviez";
import { scrapeHblinks } from "./scrapers/hblinks";
import { scrapeHubcloud } from "./scrapers/hubcloud";
import { scrapeGdflix } from "./scrapers/gdflix";
import { scrapeFilmyfly } from "./scrapers/filmyfly";
import { scrapeLinkshub } from "./scrapers/linkshub";
import { scrapeExtraflix } from "./scrapers/extraflix";
import { scrapeBollyflix } from "./scrapers/bollyflix";
import { scrapeHdhub4u } from "./scrapers/hdhub4u";
import { scrapeDrivehub } from "./scrapers/drivehub";
import { cfFetchConfigured } from "./cfFetch";
import type { FzSearchHit } from "./fzbypassClient";

const INLINE_SCRAPER_MAP: Record<string, (url: string) => Promise<BypassResponse>> = {
  vegamoviez: scrapeVegamoviez,
  hblinks: scrapeHblinks,
  hubcloud: scrapeHubcloud,
  hubdrive: scrapeHubcloud, // hubdrive pages use the same hubcloud scraper
  gdflix: scrapeGdflix,
  filmyfly: scrapeFilmyfly,
  filmyfiy: scrapeFilmyfly,
  linkshub: scrapeLinkshub,
  katlinks: scrapeLinkshub,  // katlinks has same structure as linkshub
  extraflix: scrapeExtraflix,
  bollyflix: scrapeBollyflix,
  bollyflixapp: scrapeBollyflix,
};

// CF-protected scrapers — only enabled when PROXY_URL is configured and wreq-js is available
const CF_SCRAPER_MAP: Record<string, (url: string) => Promise<BypassResponse>> = {
  hdhub4u: scrapeHdhub4u,
  drivehub: scrapeDrivehub,
};

export function getInlineScraper(url: string): ((url: string) => Promise<BypassResponse>) | null {
  try {
    const labels = new URL(url).hostname.toLowerCase().replace(/\.$/, "").split(".");
    if (labels.length < 2) return null;
    const label = labels[labels.length - 2];
    return INLINE_SCRAPER_MAP[label] ?? (cfFetchConfigured() ? CF_SCRAPER_MAP[label] ?? null : null);
  } catch {
    return null;
  }
}

/** Normalize a release title for search hit comparison — strip quality/codec/source tags. */
function normalizeInlineTitle(raw: string): string {
  return (raw ?? "")
    .replace(/^(?:download|watch|stream)\s+/i, "")  // strip leading "Download " prefix
    .replace(/\.(mkv|mp4|avi|mov|wmv|flv|webm|ts)$/i, "")
    .replace(/\b(?:2160p|1080p|720p|480p|4k|hdr|bluray|webrip|web[-.]dl|dvdrip|hdcam|amzn|nf|netflix|amazon|hulu|disney|zee5|sony|apple|hbo|multi|dual|hindi|english|dubbed|sub|season|complete|pack|s\d{1,2}e\d{1,2}|h\.?265|h\.?264|hevc|avc|dts|ddp?\d?|aac|ac3|eac3)\b.*/i, "")
    .replace(/[._-]+/g, " ")
    .trim()
    .toLowerCase();
}

/** Extract the movie/series year from a title string like "Avengers (2018)" or "Film.2018.1080p" */
function extractYearFromTitle(raw: string): string {
  const m = raw.match(/\b(19\d{2}|20[012]\d)\b/);
  return m ? m[1] : "";
}

export function normalizeInlineSearchUrl(rawUrl: string, origin: string): string {
  const value = rawUrl.trim();
  if (!value) return "";
  try {
    const url = new URL(value, origin);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return url.toString();
  } catch {
    return "";
  }
}

/**
 * Search vegamoviez, hblinks, and filmyfly for a title in parallel.
 * Returns FzSearchHit stubs (url, title, clean_title, site, year).
 * If year is provided, hits whose extracted year differs by more than 1 are filtered out.
 */
export async function searchInlineSites(title: string, year?: string): Promise<FzSearchHit[]> {
  const encodedTitle = encodeURIComponent(title);

  const vegamoviezSearch = (async (): Promise<FzSearchHit[]> => {
    try {
      const res = await fetch(
        `https://vegamoviez.im/ts-search.php?q=${encodedTitle}&page=1`,
        { signal: AbortSignal.timeout(12_000) },
      );
      if (!res.ok) return [];
      const data = await res.json() as {
        hits?: Array<{ document: { permalink?: string; url?: string; title?: string; post_title?: string; date?: string } }>
      };
      return (data.hits ?? [])
        .map((hit) => {
          const url = normalizeInlineSearchUrl(
            hit.document.permalink ?? hit.document.url ?? "",
            "https://vegamoviez.im",
          );
          if (!url) return null;
          const rawTitle = hit.document.post_title ?? hit.document.title ?? "";
          // Use year from the title string (movie year), not the publish date
          const hitYear = extractYearFromTitle(rawTitle);
          return { url, title: rawTitle, clean_title: normalizeInlineTitle(rawTitle), site: "vegamoviez", year: hitYear } satisfies FzSearchHit;
        })
        .filter((h): h is FzSearchHit => h !== null);
    } catch {
      return [];
    }
  })();

  const hblinksSearch = (async (): Promise<FzSearchHit[]> => {
    try {
      const res = await fetch(
        `https://hblinks.lol/wp-json/wp/v2/posts?search=${encodedTitle}&per_page=20`,
        { signal: AbortSignal.timeout(12_000) },
      );
      if (!res.ok) return [];
      const data = await res.json() as Array<{ link: string; title: { rendered: string }; date?: string }>;
      if (!Array.isArray(data)) return [];
      return data
        .map((item) => {
          const url = normalizeInlineSearchUrl(item.link, "https://hblinks.lol");
          if (!url) return null;
          const rawTitle = item.title?.rendered ?? "";
          // Use year from title string (movie year), not WordPress publish date
          const hitYear = extractYearFromTitle(rawTitle);
          return { url, title: rawTitle, clean_title: normalizeInlineTitle(rawTitle), site: "hblinks", year: hitYear } satisfies FzSearchHit;
        })
        .filter((h): h is FzSearchHit => h !== null);
    } catch {
      return [];
    }
  })();

  const filmyflySearch = (async (): Promise<FzSearchHit[]> => {
    try {
      const res = await fetch(
        `https://webfind.filmyflydla.space/search?q=${encodedTitle}&page=1&per_page=20`,
        { signal: AbortSignal.timeout(12_000) },
      );
      if (!res.ok) return [];
      const data = await res.json() as { results?: Array<{ url?: string; link?: string; title?: string; date?: string }> };
      return (data.results ?? [])
        .map((item) => {
          const url = normalizeInlineSearchUrl(
            item.url ?? item.link ?? "",
            "https://webfind.filmyflydla.space",
          );
          if (!url) return null;
          const rawTitle = item.title ?? "";
          // Use year from title string (movie year)
          const hitYear = extractYearFromTitle(rawTitle);
          return { url, title: rawTitle, clean_title: normalizeInlineTitle(rawTitle), site: "filmyfly", year: hitYear } satisfies FzSearchHit;
        })
        .filter((h): h is FzSearchHit => h !== null);
    } catch {
      return [];
    }
  })();

  const settled = await Promise.allSettled([vegamoviezSearch, hblinksSearch, filmyflySearch]);
  const all: FzSearchHit[] = [];
  for (const result of settled) {
    if (result.status === "fulfilled") all.push(...result.value);
  }

  if (!year) return all;
  const reqYear = Number(year);
  if (!Number.isFinite(reqYear)) return all;
  return all.filter((h) => {
    if (!h.year) return true;
    return Math.abs(Number(h.year) - reqYear) <= 1;
  });
}
