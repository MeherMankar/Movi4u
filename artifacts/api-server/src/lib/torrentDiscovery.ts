/**
 * Torrent discovery — finds magnet links for a movie from multiple free public sources.
 *
 * Sources:
 *   1. YTS API (yts.mx) — indexed by IMDB ID, returns BluRay/WEB torrents
 *   2. Torrentio (torrentio.strem.fun) — Stremio addon aggregating 10+ sites by IMDB ID
 *   3. WZML-X style search API (optional, TORRENT_SEARCH_API_URL env var)
 *
 * All three are free public APIs — no key needed for YTS and Torrentio.
 */

import { isCamOrTheaterPrint } from "./sourceMetadata";
import { logger } from "./logger";

/** Standard public trackers to include in magnet URIs. */
const PUBLIC_TRACKERS = [
  "udp://open.tracker.cl:1337/announce",
  "udp://tracker.openbittorrent.com:6969/announce",
  "udp://tracker.opentrackr.org:1337/announce",
  "udp://exodus.desync.com:6969/announce",
  "udp://tracker.torrent.eu.org:451/announce",
];

export interface TorrentResult {
  magnetUri: string;
  title: string;
  quality: string | null;
  releaseType: string | null;
  sizeBytes: number | null;
  seeds: number | null;
  source: "yts" | "torrentio" | "wzml_api";
  imdbId: string;
}

function buildMagnet(infoHash: string, displayName: string): string {
  const params = new URLSearchParams();
  params.set("xt", `urn:btih:${infoHash}`);
  params.set("dn", displayName);
  for (const tr of PUBLIC_TRACKERS) params.append("tr", tr);
  return `magnet:?${params.toString()}`;
}

function parseSize(sizeStr: string): number | null {
  const m = sizeStr.match(/^([\d.]+)\s*(B|KB|MB|GB|TB)$/i);
  if (!m) return null;
  const units: Record<string, number> = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 };
  const bytes = Math.round(parseFloat(m[1]) * (units[m[2].toUpperCase()] ?? 1));
  return Number.isFinite(bytes) && bytes > 0 ? bytes : null;
}

function extractQuality(text: string): string | null {
  return text.match(/\b(2160p|4k|1080p|720p|480p|360p)\b/i)?.[1]?.toLowerCase() ?? null;
}

function extractReleaseType(text: string): string | null {
  if (/blu[\s-]?ray|bluray/i.test(text)) return "BluRay";
  if (/web[\s-]?dl/i.test(text)) return "WEB-DL";
  if (/webrip/i.test(text)) return "WEBRip";
  if (/hdrip/i.test(text)) return "HDRip";
  if (/dvdrip/i.test(text)) return "DVDRip";
  return null;
}

// ── YTS API ───────────────────────────────────────────────────────────────────

async function searchYts(imdbId: string, title: string): Promise<TorrentResult[]> {
  try {
    const url = new URL("https://yts.mx/api/v2/list_movies.json");
    url.searchParams.set("query_term", imdbId);
    url.searchParams.set("limit", "5");

    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return [];
    const data = await res.json() as {
      data?: { movies?: Array<{
        title: string; imdb_code: string;
        torrents?: Array<{ hash: string; quality: string; type: string; size: string; size_bytes: number; seeds: number }>;
      }>}
    };

    const movies = data.data?.movies ?? [];
    const results: TorrentResult[] = [];

    for (const movie of movies) {
      for (const torrent of movie.torrents ?? []) {
        const displayName = `${movie.title}.${torrent.quality}.${torrent.type}`;
        if (isCamOrTheaterPrint(displayName)) continue;
        results.push({
          magnetUri: buildMagnet(torrent.hash, displayName),
          title: `${movie.title} [${torrent.quality} ${torrent.type}]`,
          quality: extractQuality(torrent.quality),
          releaseType: extractReleaseType(torrent.type),
          sizeBytes: torrent.size_bytes > 0 ? torrent.size_bytes : parseSize(torrent.size),
          seeds: torrent.seeds,
          source: "yts",
          imdbId: movie.imdb_code,
        });
      }
    }

    logger.info({ imdbId, count: results.length }, "[torrent] YTS results");
    return results;
  } catch (err) {
    logger.warn({ imdbId, err: (err as Error).message }, "[torrent] YTS failed");
    return [];
  }
}

// ── Torrentio (Stremio addon) ─────────────────────────────────────────────────

async function searchTorrentio(imdbId: string): Promise<TorrentResult[]> {
  try {
    // Torrentio provides streams for Stremio by IMDB ID
    const url = `https://torrentio.strem.fun/stream/movie/${imdbId}.json`;
    const res = await fetch(url, { signal: AbortSignal.timeout(12_000) });
    if (!res.ok) return [];

    const data = await res.json() as {
      streams?: Array<{
        name?: string; title?: string; infoHash?: string;
        behaviorHints?: { bingeGroup?: string; filename?: string };
      }>
    };

    const results: TorrentResult[] = [];
    const seen = new Set<string>();

    for (const stream of (data.streams ?? []).slice(0, 10)) {
      if (!stream.infoHash) continue;
      if (seen.has(stream.infoHash)) continue;
      seen.add(stream.infoHash);

      const name = stream.name ?? "";
      const titleText = stream.title ?? stream.behaviorHints?.filename ?? name;

      if (isCamOrTheaterPrint(name, titleText)) continue;

      const quality = extractQuality(name) ?? extractQuality(titleText);
      const releaseType = extractReleaseType(name) ?? extractReleaseType(titleText);
      const displayName = titleText.split("\n")[0].trim() || imdbId;

      // Extract size from title text (e.g. "👤 1234 💾 2.3 GB ⚙️ ...")
      const sizeMatch = titleText.match(/💾\s*([\d.]+\s*(?:GB|MB|TB|B))/i);
      const sizeBytes = sizeMatch ? parseSize(sizeMatch[1].trim()) : null;

      // Extract seeds from title (👤 1234)
      const seedMatch = titleText.match(/👤\s*(\d+)/);
      const seeds = seedMatch ? parseInt(seedMatch[1], 10) : null;

      results.push({
        magnetUri: buildMagnet(stream.infoHash, displayName),
        title: displayName,
        quality,
        releaseType,
        sizeBytes,
        seeds,
        source: "torrentio",
        imdbId,
      });
    }

    logger.info({ imdbId, count: results.length }, "[torrent] Torrentio results");
    return results;
  } catch (err) {
    logger.warn({ imdbId, err: (err as Error).message }, "[torrent] Torrentio failed");
    return [];
  }
}

// ── WZML-X style search API ───────────────────────────────────────────────────

async function searchWzmlApi(title: string, imdbId: string): Promise<TorrentResult[]> {
  const apiBase = (process.env.TORRENT_SEARCH_API_URL ?? "").replace(/\/$/, "");
  if (!apiBase) return [];

  try {
    const url = `${apiBase}/api/v1/search?site=all&query=${encodeURIComponent(title)}&limit=20`;
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return [];

    const data = await res.json() as {
      total?: number;
      data?: Array<{
        name?: string; url?: string; size?: string; seeders?: number;
        magnet?: string; torrent?: string;
        torrents?: Array<{ quality?: string; type?: string; size?: string; magnet?: string; torrent?: string }>;
      }>
    };

    const results: TorrentResult[] = [];
    for (const item of data.data ?? []) {
      // Items with nested quality variants (YTS-style results from the API)
      if (item.torrents?.length) {
        for (const t of item.torrents) {
          if (!t.magnet) continue;
          const label = `${item.name ?? ""} ${t.quality ?? ""} ${t.type ?? ""}`.trim();
          if (isCamOrTheaterPrint(label)) continue;
          results.push({
            magnetUri: t.magnet,
            title: label || (item.name ?? ""),
            quality: extractQuality(t.quality ?? ""),
            releaseType: extractReleaseType(t.type ?? ""),
            sizeBytes: parseSize(t.size ?? ""),
            seeds: null,
            source: "wzml_api",
            imdbId,
          });
        }
      } else if (item.magnet) {
        const label = item.name ?? "";
        if (isCamOrTheaterPrint(label)) continue;
        results.push({
          magnetUri: item.magnet,
          title: label,
          quality: extractQuality(label),
          releaseType: extractReleaseType(label),
          sizeBytes: parseSize(item.size ?? ""),
          seeds: item.seeders ?? null,
          source: "wzml_api",
          imdbId,
        });
      }
    }

    logger.info({ title, count: results.length }, "[torrent] WZML API results");
    return results;
  } catch (err) {
    logger.warn({ title, err: (err as Error).message }, "[torrent] WZML API failed");
    return [];
  }
}

// ── Main discovery function ───────────────────────────────────────────────────

/**
 * Discover torrent sources for a movie from YTS, Torrentio, and optional WZML API.
 * Runs all three in parallel and merges/deduplicates by infoHash.
 */
export async function discoverTorrents(
  imdbId: string,
  title: string,
  year?: number,
): Promise<TorrentResult[]> {
  if (!imdbId.startsWith("tt")) {
    logger.warn({ imdbId }, "[torrent] Invalid IMDB ID format");
    return [];
  }

  const [ytsResults, torrentioResults, wzmlResults] = await Promise.allSettled([
    searchYts(imdbId, title),
    searchTorrentio(imdbId),
    searchWzmlApi(title, imdbId),
  ]);

  const all: TorrentResult[] = [
    ...(ytsResults.status === "fulfilled" ? ytsResults.value : []),
    ...(torrentioResults.status === "fulfilled" ? torrentioResults.value : []),
    ...(wzmlResults.status === "fulfilled" ? wzmlResults.value : []),
  ];

  // Deduplicate by infoHash extracted from magnet URI
  const seen = new Set<string>();
  const deduped = all.filter((r) => {
    const hashMatch = r.magnetUri.match(/xt=urn:btih:([a-f0-9]{40}|[a-z2-7]{32})/i);
    const hash = hashMatch?.[1]?.toLowerCase() ?? r.magnetUri;
    if (seen.has(hash)) return false;
    seen.add(hash);
    return true;
  });

  // Sort: 2160p > 1080p > 720p > 480p, then by seeds desc
  const qualityOrder: Record<string, number> = { "2160p": 4, "4k": 4, "1080p": 3, "720p": 2, "480p": 1 };
  deduped.sort((a, b) => {
    const qa = qualityOrder[a.quality ?? ""] ?? 0;
    const qb = qualityOrder[b.quality ?? ""] ?? 0;
    if (qb !== qa) return qb - qa;
    return (b.seeds ?? 0) - (a.seeds ?? 0);
  });

  logger.info({ imdbId, title, year, total: deduped.length }, "[torrent] Discovery complete");
  return deduped;
}
