import { BypassResponse } from "./bypassClient";
import { scrapeVegamoviez } from "./scrapers/vegamoviez";
import { scrapeHblinks } from "./scrapers/hblinks";
import { scrapeHubcloud } from "./scrapers/hubcloud";
import { scrapeGdflix } from "./scrapers/gdflix";
import { scrapeFilmyfly } from "./scrapers/filmyfly";
import type { FzSearchHit } from "./fzbypassClient";

const INLINE_SCRAPER_MAP: Record<string, (url: string) => Promise<BypassResponse>> = {
  vegamoviez: scrapeVegamoviez,
  hblinks: scrapeHblinks,
  hubcloud: scrapeHubcloud,
  hubdrive: scrapeHubcloud, // hubdrive pages use the same hubcloud scraper
  gdflix: scrapeGdflix,
  filmyfly: scrapeFilmyfly,
  filmyfiy: scrapeFilmyfly,
};

export function getInlineScraper(url: string): ((url: string) => Promise<BypassResponse>) | null {
  try {
    const labels = new URL(url).hostname.toLowerCase().replace(/\.$/, "").split(".");
    if (labels.length < 2) return null;
    const label = labels[labels.length - 2];
    return INLINE_SCRAPER_MAP[label] ?? null;
  } catch {
    return null;
  }
}

/** Normalize a release title for search hit comparison — strip quality/codec/source tags. */
function normalizeInlineTitle(raw: string): string {
  return (raw ?? "")
    .replace(/\.(mkv|mp4|avi|mov|wmv|flv|webm|ts)$/i, "")
    .replace(/\b(?:2160p|1080p|720p|480p|4k|hdr|bluray|webrip|web[-.]dl|dvdrip|hdcam|amzn|nf|netflix|amazon|hulu|disney|zee5|sony|apple|hbo|multi|dual|hindi|english|dubbed|sub|season|complete|pack|s\d{1,2}e\d{1,2}|h\.?265|h\.?264|hevc|avc|dts|ddp?\d?|aac|ac3|eac3)\b.*/i, "")
    .replace(/[._-]+/g, " ")
    .trim()
    .toLowerCase();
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
          const url = hit.document.permalink ?? hit.document.url ?? "";
          if (!url) return null;
          const rawTitle = hit.document.post_title ?? hit.document.title ?? "";
          const hitYear = hit.document.date ? hit.document.date.slice(0, 4) : "";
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
        `https://hblinks.lol/wp-json/wp/v2/posts?search=${encodedTitle}&per_page=10`,
        { signal: AbortSignal.timeout(12_000) },
      );
      if (!res.ok) return [];
      const data = await res.json() as Array<{ link: string; title: { rendered: string }; date?: string }>;
      if (!Array.isArray(data)) return [];
      return data
        .map((item) => {
          if (!item.link) return null;
          const rawTitle = item.title?.rendered ?? "";
          const hitYear = item.date ? item.date.slice(0, 4) : "";
          return { url: item.link, title: rawTitle, clean_title: normalizeInlineTitle(rawTitle), site: "hblinks", year: hitYear } satisfies FzSearchHit;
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
          const url = item.url ?? item.link ?? "";
          if (!url) return null;
          const rawTitle = item.title ?? "";
          const hitYear = item.date ? item.date.slice(0, 4) : "";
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
