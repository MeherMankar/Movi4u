import {
  buildFzSearchVariants,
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
  const variants = buildFzSearchVariants(searchTitle).slice(0, 3);
  const settled = await Promise.allSettled(
    variants.map((variant) => searchInlineSites(variant, yearText || undefined)),
  );
  const hits = new Map<string, Awaited<ReturnType<typeof searchInlineSites>>[number]>();
  for (const result of settled) {
    if (result.status === "rejected") {
      logger.warn({ err: result.reason, title }, "Built-in title scraper failed.");
      continue;
    }
    for (const hit of result.value) {
      if (hit.url && !hits.has(hit.url)) hits.set(hit.url, hit);
    }
  }

  const inlinePages: FzBypassedResult[] = [...hits.values()].map((hit) => ({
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

  const apiHits = await fzSearch(searchTitle, yearText || undefined, 10);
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
