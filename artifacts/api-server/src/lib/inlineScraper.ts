import { BypassResponse } from "./bypassClient";
import { scrapeVegamoviez } from "./scrapers/vegamoviez";
import { scrapeHblinks } from "./scrapers/hblinks";
import { scrapeHubcloud } from "./scrapers/hubcloud";
import { scrapeGdflix } from "./scrapers/gdflix";
import { scrapeFilmyfly } from "./scrapers/filmyfly";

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
