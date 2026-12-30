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
import { scrapeHowBlogs } from "./scrapers/howblogs";
import { cfFetch, cfFetchConfigured } from "./cfFetch";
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
  howblogs: scrapeHowBlogs,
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
  return (raw ?? "").trim()
    .replace(/^(?:download|watch|stream)\s+/i, "")  // strip leading "Download " prefix
    .replace(/\.(mkv|mp4|avi|mov|wmv|flv|webm|ts)$/i, "")
    .replace(/\s*[-–|»]\s*(?:extraflix|vegamoviez|hdhub4u|filmyfly|bollyflix|hdwebmovies|4khdhub|filmycab|filmyfiy|skymovieshd|movies4u|rogmovies).*$/i, "")
    .replace(/\s*(?:\[[^\]]*(?:hindi|english|tamil|telugu|korean|japanese|chinese|malayalam|kannada|bengali|marathi|dual|multi|dubbed)[^\]]*\]|\{[^}]*(?:hindi|english|tamil|telugu|korean|japanese|chinese|malayalam|kannada|bengali|marathi|dual|multi|dubbed)[^}]*\}|\((?!\d{4}\))[^)]*(?:hindi|english|tamil|telugu|korean|japanese|chinese|malayalam|kannada|bengali|marathi|dual|multi|dubbed)[^)]*\))/gi, "")
    .replace(/\s*\{[^}]*\}/g, "")
    .replace(/\b(?:2160p|1440p|1080p|720p|480p|360p|4k|hdrip|hdr|bluray|blu-ray|bdrip|webrip|web[-.]dl|webdl|hdtv|dvdrip|dvd|hdcam|fhd|uhd|hevc|x264|x265|h\.?264|h\.?265|av1|amzn|nf|netflix|amazon|hulu|disney|zee5|sony|apple|hbo|prime|jio|mx|multi|dual|hindi|english|dubbed|sub|hollywood\s+movie|bollywood\s+movie|season|complete|pack|s\d{1,2}e\d{1,2}|dts|ddp?\d?|aac|ac3|eac3)\b.*/i, "")
    .replace(/[._-]+/g, " ")
    .trim()
    .toLowerCase();
}

/** Extract the movie/series year from a title string like "Avengers (2018)" or "Film.2018.1080p" */
function extractYearFromTitle(raw: string): string {
  const m = raw.match(/\b(?:19|20)\d{2}\b/);
  return m ? m[0] : "";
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

interface SearchResponse {
  status: number;
  text: string;
  url: string;
}

const SEARCH_REQUEST_TIMEOUT_MS = 8_000;
const SEARCH_ALL_SITES_TIMEOUT_MS = 20_000;
const SEARCH_STOP_WORDS = new Set([
  "the", "a", "an", "of", "in", "on", "at", "to", "for", "and", "or",
  "is", "it", "its", "with", "by", "from", "as", "be", "was", "are",
]);

function decodeHtml(value: string): string {
  return value.replace(/&(#x[\da-f]+|#\d+|amp|quot|apos|#39|lt|gt);/gi, (entity, code: string) => {
    const normalized = code.toLowerCase();
    if (normalized === "amp") return "&";
    if (normalized === "quot") return "\"";
    if (normalized === "apos" || normalized === "#39") return "'";
    if (normalized === "lt") return "<";
    if (normalized === "gt") return ">";
    const numeric = normalized.startsWith("#x")
      ? Number.parseInt(normalized.slice(2), 16)
      : Number.parseInt(normalized.slice(1), 10);
    return Number.isSafeInteger(numeric) && numeric >= 0 && numeric <= 0x10ffff
      ? String.fromCodePoint(numeric)
      : entity;
  });
}

function htmlText(value: string): string {
  return decodeHtml(value
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim());
}

function searchWords(value: string): string[] {
  return value.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((word) => word.length > 2 && !SEARCH_STOP_WORDS.has(word));
}

function titleMatches(query: string, candidate: string, year = ""): boolean {
  const queryWords = new Set(searchWords(query));
  if (!queryWords.size) return false;
  const candidateWords = new Set(searchWords(candidate));
  const overlap = [...queryWords].filter((word) => candidateWords.has(word)).length / queryWords.size;
  if (overlap < 0.6) return false;
  const candidateYear = extractYearFromTitle(candidate);
  return !year || !candidateYear || candidateYear === year;
}

function hostIsAllowed(hostname: string, allowedRoots: string[]): boolean {
  const normalized = hostname.toLowerCase().replace(/\.$/, "");
  return allowedRoots.some((root) => normalized === root || normalized.endsWith(`.${root}`));
}

function safeSearchUrl(raw: string, base: string, allowedRoots: string[]): string {
  const normalized = normalizeInlineSearchUrl(raw, base);
  if (!normalized) return "";
  try {
    const url = new URL(normalized);
    if (url.username || url.password || (url.port && url.port !== "443")) return "";
    return hostIsAllowed(url.hostname, allowedRoots) ? url.toString() : "";
  } catch {
    return "";
  }
}

function isChallengePage(text: string): boolean {
  const lowered = text.toLowerCase();
  return (text.length < 20_000 && lowered.includes("just a moment")) ||
    (text.length < 2_000 && lowered.includes("enable javascript")) ||
    lowered.includes("challenge-platform");
}

async function fetchSearchResponse(
  url: string,
  signal: AbortSignal,
  headers: Record<string, string> = {},
  allowNotFound = false,
): Promise<SearchResponse | null> {
  let response: Response | null = null;
  let body = "";
  try {
    response = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; Movi4uSearch/1.0)",
        "Accept": "text/html,application/json;q=0.9,*/*;q=0.8",
        ...headers,
      },
      signal: AbortSignal.any([signal, AbortSignal.timeout(SEARCH_REQUEST_TIMEOUT_MS)]),
    });
    body = await response.text();
    if ((response.ok || allowNotFound && response.status === 404) && !isChallengePage(body)) {
      return { status: response.status, text: body, url: response.url || url };
    }
  } catch {
    if (signal.aborted) return null;
  }

  const shouldTryCf = cfFetchConfigured() && !signal.aborted &&
    (!response || response.status === 403 || response.status === 429 || isChallengePage(body));
  if (!shouldTryCf) return null;

  const fallback = await cfFetch(url, { maxAttempts: 1, signal });
  if (!fallback?.ok || isChallengePage(fallback.text)) return null;
  return { status: fallback.status, text: fallback.text, url: fallback.url || url };
}

function parseJson(text: string): Record<string, unknown> | unknown[] | null {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" ? value as Record<string, unknown> | unknown[] : null;
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function makeSearchHit(
  rawUrl: string,
  rawTitle: string,
  site: string,
  query: string,
  year: string,
  base: string,
  allowedRoots: string[],
): FzSearchHit | null {
  const url = safeSearchUrl(rawUrl, base, allowedRoots);
  const title = htmlText(rawTitle);
  if (!url || title.length < 3 || title.length > 300) return null;
  if (!titleMatches(query, title, year) && !titleMatches(query, url, year)) return null;
  return {
    url,
    title,
    clean_title: normalizeInlineTitle(title),
    site,
    year: extractYearFromTitle(title),
  };
}

function extractHtmlHits(
  text: string,
  responseUrl: string,
  query: string,
  year: string,
  site: string,
  allowedRoots: string[],
): FzSearchHit[] {
  let base: URL;
  try {
    base = new URL(responseUrl);
  } catch {
    return [];
  }
  if (!hostIsAllowed(base.hostname, allowedRoots)) return [];

  const hits = new Map<string, FzSearchHit>();
  const anchor = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchor.exec(text)) !== null) {
    const attributes = match[1];
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attributes);
    const href = decodeHtml(hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? "").trim();
    const body = match[2];
    const alt = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(body);
    const label = htmlText(body) || decodeHtml(alt?.[1] ?? alt?.[2] ?? "");
    const hit = makeSearchHit(href, label, site, query, year, base.toString(), allowedRoots);
    if (!hit) continue;

    const path = new URL(hit.url).pathname.toLowerCase();
    if (!path || path.length < 5 ||
      ["/category/", "/tag/", "/page/", "/wp-", "/feed", "/author/", "/search"].some((part) => path.includes(part))) {
      continue;
    }
    if (!hits.has(hit.url)) hits.set(hit.url, hit);
    if (hits.size >= 10) break;
  }
  return [...hits.values()];
}

function parseWordPressPosts(
  value: unknown,
  query: string,
  year: string,
  site: string,
  allowedRoots: string[],
): FzSearchHit[] {
  if (!Array.isArray(value)) return [];
  const hits = new Map<string, FzSearchHit>();
  for (const rawPost of value) {
    const post = asRecord(rawPost);
    if (!post) continue;
    const title = asRecord(post.title);
    const renderedTitle = typeof title?.rendered === "string"
      ? title.rendered
      : typeof post.title === "string" ? post.title : "";
    const link = typeof post.link === "string" ? post.link : "";
    let displayTitle = renderedTitle;
    if (!displayTitle && link) {
      try {
        displayTitle = new URL(link).pathname.split("/").filter(Boolean).pop()?.replace(/[-_]+/g, " ") ?? "";
      } catch {
        displayTitle = "";
      }
    }
    const hit = makeSearchHit(
      link,
      displayTitle,
      site,
      query,
      year,
      `https://${allowedRoots[0]}`,
      allowedRoots,
    );
    if (hit) hits.set(hit.url, hit);
  }
  return [...hits.values()].slice(0, 10);
}

async function searchWordPressApi(
  hosts: string[],
  title: string,
  year: string,
  site: string,
  signal: AbortSignal,
): Promise<FzSearchHit[]> {
  for (const host of hosts) {
    const base = `https://${host}`;
    const fetchPage = async (page: number) => {
      const url = `${base}/wp-json/wp/v2/posts?per_page=100&page=${page}&orderby=date&order=desc`;
      const response = await fetchSearchResponse(url, signal, { "Accept": "application/json" });
      if (!response || response.status === 400 || response.status === 404) return [];
      const parsed = parseJson(response.text);
      return Array.isArray(parsed) ? parsed : [];
    };

    const firstPage = await fetchPage(1);
    if (!firstPage.length) continue;
    const hits = parseWordPressPosts(firstPage, title, year, site, [host]);
    if (hits.length >= 10) return hits;
    const allPosts = [...firstPage];
    const remaining = await Promise.all([2, 3].map(fetchPage));
    for (const posts of remaining) allPosts.push(...posts);
    const seen = new Set(hits.map((hit) => hit.url));
    for (const hit of parseWordPressPosts(allPosts, title, year, site, [host])) {
      if (!seen.has(hit.url)) hits.push(hit);
      if (hits.length >= 10) break;
    }
    if (hits.length) return hits;
  }
  return [];
}

async function searchWordPressPage(
  hosts: string[],
  title: string,
  year: string,
  site: string,
  signal: AbortSignal,
  searchParam = "s",
  searchPath = "/",
): Promise<FzSearchHit[]> {
  for (const host of hosts) {
    const url = new URL(searchPath, `https://${host}`);
    url.searchParams.set(searchParam, title);
    if (site === "skymovieshd") url.searchParams.set("cat", "All");
    const response = await fetchSearchResponse(url.toString(), signal);
    if (!response || response.status !== 200 && response.status !== 203) continue;
    const hits = extractHtmlHits(response.text, response.url, title, year, site, hosts);
    if (hits.length) return hits;
  }
  return [];
}

async function searchHblinks(title: string, year: string, signal: AbortSignal): Promise<FzSearchHit[]> {
  const url = new URL("/wp-json/wp/v2/posts", "https://hblinks.lol");
  url.searchParams.set("search", title);
  url.searchParams.set("per_page", "20");
  const response = await fetchSearchResponse(url.toString(), signal, { "Accept": "application/json" });
  const posts = response ? parseJson(response.text) : null;
  return parseWordPressPosts(posts, title, year, "hblinks", ["hblinks.lol"]);
}

function parseTypesenseHits(
  payload: Record<string, unknown>,
  base: string,
  titleKeys: string[],
  urlKeys: string[],
  query: string,
  year: string,
  site: string,
  allowedRoots: string[],
): FzSearchHit[] {
  const rawHits = Array.isArray(payload.hits) ? payload.hits : [];
  const hits = new Map<string, FzSearchHit>();
  for (const rawHit of rawHits) {
    const document = asRecord(asRecord(rawHit)?.document);
    if (!document) continue;
    const rawTitle = titleKeys.map((key) => document[key]).find((value) => typeof value === "string");
    const rawUrl = urlKeys.map((key) => document[key]).find((value) => typeof value === "string");
    if (typeof rawUrl !== "string") continue;
    const title = typeof rawTitle === "string" ? rawTitle : rawUrl;
    const hit = makeSearchHit(rawUrl, title, site, query, year, base, allowedRoots);
    if (hit) hits.set(hit.url, hit);
    if (hits.size >= 10) break;
  }
  return [...hits.values()];
}

async function searchVegamoviez(title: string, year: string, signal: AbortSignal): Promise<FzSearchHit[]> {
  for (const host of ["vegamoviez.im", "vegamoviez.cv", "vegamoviez.bar"]) {
    const base = `https://${host}`;
    const apiUrl = new URL("/ts-search.php", base);
    apiUrl.searchParams.set("q", title);
    apiUrl.searchParams.set("page", "1");
    const apiResponse = await fetchSearchResponse(apiUrl.toString(), signal, {
      "Referer": `${base}/search.html`,
      "Accept": "application/json",
    });
    const payload = apiResponse ? asRecord(parseJson(apiResponse.text)) : null;
    if (payload) {
      const hits = parseTypesenseHits(
        payload, base, ["post_title", "title"], ["permalink", "url", "link"],
        title, year, "vegamoviez", [host],
      );
      if (hits.length) return hits;
    }

    const searchUrl = new URL("/search.html", base);
    searchUrl.searchParams.set("q", title);
    searchUrl.searchParams.set("page", "1");
    const htmlResponse = await fetchSearchResponse(searchUrl.toString(), signal);
    if (!htmlResponse) continue;
    const hits = extractHtmlHits(htmlResponse.text, htmlResponse.url, title, year, "vegamoviez", [host]);
    if (hits.length) return hits;
  }
  return [];
}

async function searchExtraflix(title: string, year: string, signal: AbortSignal): Promise<FzSearchHit[]> {
  for (const subdomain of ["e16", "e15", "e14", "e13", "e12", "www", ""]) {
    const host = `${subdomain ? `${subdomain}.` : ""}extraflix.mobi`;
    const base = `https://${host}`;
    const url = new URL("/api/search.php", base);
    url.searchParams.set("q", title);
    url.searchParams.set("page", "1");
    const response = await fetchSearchResponse(url.toString(), signal, {
      "Referer": `${base}/search.html`,
      "Accept": "application/json",
    });
    const payload = response ? asRecord(parseJson(response.text)) : null;
    if (!payload) continue;
    const hits = parseTypesenseHits(
      payload, base, ["t", "title", "post_title"], ["u", "url", "permalink"],
      title, year, "extraflix", [host],
    );
    if (hits.length) return hits;
  }
  return [];
}

function filmyflySlug(title: string): string {
  return title.replace(/[()]/g, "")
    .replace(/[^A-Za-z0-9 ]/g, "")
    .replace(/\s+/g, "-")
    .replace(/^-|-$/g, "") || "item";
}

async function searchFilmyfly(title: string, year: string, signal: AbortSignal): Promise<FzSearchHit[]> {
  const base = "https://filmyfly.ml";
  const searchApi = async (apiBase: string, referer: string, allowNotFound: boolean) => {
    const url = new URL(`${apiBase.replace(/\/+$/, "")}/search`);
    url.searchParams.set("q", title);
    url.searchParams.set("page", "1");
    url.searchParams.set("per_page", "20");
    const response = await fetchSearchResponse(
      url.toString(),
      signal,
      { "Referer": referer, "Accept": "application/json" },
      allowNotFound,
    );
    const payload = response ? asRecord(parseJson(response.text)) : null;
    const results = Array.isArray(payload?.results) ? payload.results : [];
    const hits = new Map<string, FzSearchHit>();
    for (const rawItem of results) {
      const item = asRecord(rawItem);
      const id = item?.filmyfly;
      const itemTitle = typeof item?.title === "string" ? item.title : "";
      if ((typeof id !== "string" && typeof id !== "number") || !itemTitle) continue;
      const itemId = encodeURIComponent(String(id));
      const urlSlug = encodeURIComponent(filmyflySlug(itemTitle));
      const itemUrl = `${base}/movie/${itemId}/${urlSlug}.html`;
      const hit = makeSearchHit(itemUrl, itemTitle, "filmyfly", title, year, base, ["filmyfly.ml"]);
      if (hit) hits.set(hit.url, hit);
      if (hits.size >= 10) break;
    }
    return [...hits.values()];
  };

  const defaultApi = "https://webfind.filmyflydla.space";
  const defaultHits = await searchApi(defaultApi, `${base}/`, true);
  if (defaultHits.length) return defaultHits;

  for (const domain of ["filmyfly.ml", "filmyfly.net", "filmyfly.ws", "filmyfly.lol"]) {
    const searchPage = new URL("/search.html", `https://${domain}`);
    searchPage.searchParams.set("search", title);
    const response = await fetchSearchResponse(searchPage.toString(), signal);
    if (!response) continue;
    const discovered = /\bvar\s+API\s*=\s*["'](https?:\/\/[^"']+)["']/i.exec(response.text)?.[1];
    if (!discovered) continue;
    try {
      const apiUrl = new URL(discovered);
      if (apiUrl.protocol !== "https:" || !hostIsAllowed(apiUrl.hostname, ["filmyflydla.space"])) continue;
      const hits = await searchApi(apiUrl.toString().replace(/\/+$/, ""), `https://${domain}/`, true);
      if (hits.length) return hits;
    } catch {
      continue;
    }
  }
  return [];
}

async function searchDudux(title: string, year: string, signal: AbortSignal): Promise<FzSearchHit[]> {
  const url = new URL("/api/posts", "https://ddl.dudux.lol");
  url.searchParams.set("q", title);
  url.searchParams.set("limit", "20");
  if (year) url.searchParams.set("year", year);
  const response = await fetchSearchResponse(url.toString(), signal, { "Accept": "application/json" });
  const payload = response ? asRecord(parseJson(response.text)) : null;
  const items = Array.isArray(payload?.items) ? payload.items : [];
  const hits = new Map<string, FzSearchHit>();
  for (const rawItem of items) {
    const item = asRecord(rawItem);
    const itemTitle = typeof item?.title === "string" ? item.title : "";
    const slug = typeof item?.slug === "string" ? item.slug : "";
    if (!itemTitle || !slug) continue;
    const releaseYear = typeof item?.releaseDate === "string" ? item.releaseDate.slice(0, 4) : "";
    if (year && releaseYear && Math.abs(Number(releaseYear) - Number(year)) > 1) continue;
    const hit = makeSearchHit(
      `https://ddl.dudux.lol/${slug}`, itemTitle, "dudux", title, year,
      "https://ddl.dudux.lol", ["ddl.dudux.lol"],
    );
    if (hit) hits.set(hit.url, { ...hit, year: releaseYear || hit.year });
    if (hits.size >= 5) break;
  }
  return [...hits.values()];
}

async function searchSlugFallback(title: string, year: string): Promise<FzSearchHit[]> {
  const baseSlug = title.toLowerCase()
    .replace(/[:']/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
  if (!baseSlug) return [];
  const slugs = new Set<string>();
  if (year) slugs.add(`${baseSlug}-${year}`);
  slugs.add(baseSlug);
  for (const prefix of ["the-", "a-", "an-"]) {
    if (!baseSlug.startsWith(prefix)) continue;
    const shorter = baseSlug.slice(prefix.length);
    if (year) slugs.add(`${shorter}-${year}`);
    slugs.add(shorter);
  }

  const targets = [
    { site: "hdhub4u", base: "https://new18.hdhub4u.cl", host: "new18.hdhub4u.cl" },
    { site: "vegamoviez", base: "https://vegamoviez.im", host: "vegamoviez.im" },
  ];
  const probes = targets.flatMap((target) => [...slugs].slice(0, 3).map(async (slug) => {
    const url = `${target.base}/${slug}/`;
    const controller = new AbortController();
    const response = await fetchSearchResponse(url, controller.signal);
    if (!response || response.status !== 200 ||
      /page not found|404 not found|nothing found/i.test(response.text)) return null;
    const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(response.text);
    const displayTitle = htmlText(titleMatch?.[1] ?? "") .split(/\||–/)[0].trim() || title;
    return {
      url: response.url || url,
      title: displayTitle,
      clean_title: normalizeInlineTitle(displayTitle),
      site: target.site,
      year: extractYearFromTitle(displayTitle) || year,
    } satisfies FzSearchHit;
  }));
  const settled = await Promise.allSettled(probes);
  const hits = new Map<string, FzSearchHit>();
  for (const result of settled) {
    if (result.status === "fulfilled" && result.value) hits.set(result.value.url, result.value);
  }
  return [...hits.values()].slice(0, 3);
}

type InlineSiteSearch = (title: string, year: string, signal: AbortSignal) => Promise<FzSearchHit[]>;

async function searchSkyMoviesHd(title: string, year: string, signal: AbortSignal): Promise<FzSearchHit[]> {
  const host = "new7.skymovieshd.clinic";
  const searchHits = await searchWordPressPage(
    [host], title, year, "skymovieshd", signal, "search", "/search.php",
  );
  if (searchHits.length) return searchHits;
  const homepage = `https://${host}/`;
  const response = await fetchSearchResponse(homepage, signal);
  return response
    ? extractHtmlHits(response.text, response.url, title, year, "skymovieshd-home", [host])
    : [];
}

const INLINE_SITE_SEARCHES: InlineSiteSearch[] = [
  (title, year, signal) => searchWordPressApi(
    ["new18.hdhub4u.cl", "hdhub4u.cfd", "hdhub4u.show", "hdhub4u.skin"],
    title, year, "hdhub4u", signal,
  ),
  searchVegamoviez,
  searchExtraflix,
  searchFilmyfly,
  (title, year, signal) => searchWordPressPage(["4khdhub.one", "4khdhub.live"], title, year, "4khdhub", signal),
  (title, year, signal) => searchWordPressPage(["hdwebmovies.live", "hdwebmovies.cx"], title, year, "hdwebmovies", signal),
  (title, year, signal) => searchWordPressPage(["bollyflix.gd", "bollyflix.in", "bollyflix.com"], title, year, "bollyflix", signal),
  (title, year, signal) => searchWordPressPage(
    ["movies4u.garden", "new12.movies4u.garden", "www.movies4u.garden"],
    title, year, "movies4u", signal,
  ),
  searchSkyMoviesHd,
  (title, year, signal) => searchWordPressPage(["rogmovies.hair", "rogmovies.cool", "rogmovies.com"], title, year, "rogmovies", signal),
  searchDudux,
  searchHblinks,
];

/**
 * Search the same index-site families as FZBypassBot, concurrently, then
 * round-robin results so one site cannot crowd out the others.
 */
export async function searchInlineSites(title: string, year?: string): Promise<FzSearchHit[]> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SEARCH_ALL_SITES_TIMEOUT_MS);
  let settled: PromiseSettledResult<FzSearchHit[]>[];
  try {
    settled = await Promise.allSettled(
      INLINE_SITE_SEARCHES.map((searchSite) => searchSite(title, year ?? "", controller.signal)),
    );
  } finally {
    clearTimeout(timeout);
  }

  const perSiteHits = settled.flatMap((result) =>
    result.status === "fulfilled" && result.value.length ? [result.value] : [],
  );
  const combined: FzSearchHit[] = [];
  const seen = new Set<string>();
  const maxResults = INLINE_SITE_SEARCHES.length;
  for (let index = 0; combined.length < maxResults; index++) {
    let added = false;
    for (const siteHits of perSiteHits) {
      const hit = siteHits[index];
      if (!hit) continue;
      added = true;
      if (seen.has(hit.url)) continue;
      seen.add(hit.url);
      combined.push(hit);
      if (combined.length >= maxResults) break;
    }
    if (!added) break;
  }
  if (combined.length) return combined;
  return searchSlugFallback(title, year ?? "");
}
