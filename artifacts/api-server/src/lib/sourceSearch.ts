import {
  fzConfigured,
  fzSearch,
  type FzBypassedResult,
} from "./fzbypassClient";
import { searchInlineSites } from "./inlineScraper";
import { logger } from "./logger";

export interface SourceSearchResult {
  pages: FzBypassedResult[];
  source: "inline" | "api" | "none";
}

export function titleSearchVariants(title: string): string[] {
  const normalized = title.trim();
  const variants = [normalized];
  if (/\bramayana\b/i.test(normalized)) {
    variants.push(normalized.replace(/\bramayana\b/gi, "Ramayan"));
  } else if (/\bramayan\b/i.test(normalized)) {
    variants.push(normalized.replace(/\bramayan\b/gi, "Ramayana"));
  }
  return [...new Set(variants.filter(Boolean))];
}

export async function searchInlineFirst(
  title: string,
  year?: string | number,
): Promise<SourceSearchResult> {
  const requestedTitle = title.trim();
  const providedYear = year ? String(year).trim() : "";
  const trailingYear = providedYear ? null : /\b((?:19|20)\d{2})\s*$/.exec(requestedTitle);
  const titleWithoutYear = trailingYear
    ? requestedTitle.slice(0, trailingYear.index).trim()
    : requestedTitle;
  const searchTitle = titleWithoutYear || requestedTitle;
  const yearText = providedYear || trailingYear?.[1] || "";
  let localHits: Awaited<ReturnType<typeof searchInlineSites>> = [];
  try {
    localHits = await searchInlineSites(searchTitle, yearText || undefined);
    if (!localHits.length) {
      for (const variant of titleSearchVariants(searchTitle).slice(1)) {
        const aliasHits = await searchInlineSites(variant, yearText || undefined);
        if (aliasHits.length) {
          localHits = aliasHits;
          break;
        }
      }
    }
  } catch (err) {
    logger.warn({ err, title }, "Built-in title scraper failed.");
  }

  const inlinePages: FzBypassedResult[] = localHits.map((hit) => ({
    site: hit.site,
    page_url: hit.url,
    title: hit.title,
    clean_title: hit.clean_title,
    year: hit.year || yearText,
    ok: false,
    links: [],
    error: "inline:needs-bypass",
  }));
  if (!fzConfigured()) {
    return { pages: inlinePages, source: inlinePages.length ? "inline" : "none" };
  }

  let apiHits = await fzSearch(searchTitle, yearText || undefined, 10);
  if (!apiHits.length) {
    for (const variant of titleSearchVariants(searchTitle).slice(1)) {
      const aliasHits = await fzSearch(variant, yearText || undefined, 10);
      if (aliasHits.length) {
        apiHits = aliasHits;
        break;
      }
    }
  }
  const apiPages: FzBypassedResult[] = apiHits
    .filter((hit) => Boolean(hit.url))
    .map((hit) => ({
      site: hit.site,
      page_url: hit.url,
      title: hit.title || searchTitle,
      clean_title: hit.clean_title || searchTitle,
      year: hit.year || yearText,
      ok: false,
      links: [],
      error: "fzsearch:needs-bypass",
    }));
  const mergedPages = new Map(inlinePages.map((page) => [page.page_url, page]));
  for (const page of apiPages) {
    if (page.page_url) mergedPages.set(page.page_url, page);
  }
  return {
    pages: [...mergedPages.values()],
    source: apiPages.length ? "api" : inlinePages.length ? "inline" : "api",
  };
}
