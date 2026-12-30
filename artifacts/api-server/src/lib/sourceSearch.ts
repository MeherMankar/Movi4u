import {
  buildFzSearchVariants,
  fzConfigured,
  fzSearchAndBypass,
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
  const yearText = year ? String(year) : "";
  const variants = buildFzSearchVariants(title).slice(0, 3);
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

  if (hits.size > 0) {
    return {
      source: "inline",
      pages: [...hits.values()].map((hit) => ({
        site: hit.site,
        page_url: hit.url,
        title: hit.title,
        clean_title: hit.clean_title,
        year: hit.year || yearText,
        ok: false,
        links: [],
        error: "inline:needs-bypass",
      })),
    };
  }

  if (!fzConfigured()) return { pages: [], source: "none" };

  let pages = await fzSearchAndBypass(title, yearText || undefined);
  if (pages.length === 0 && yearText) {
    pages = await fzSearchAndBypass(title);
  }
  return { pages, source: "api" };
}
