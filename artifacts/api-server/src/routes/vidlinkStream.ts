import { Router } from "express";
import { logger } from "../lib/logger";
import { optionalAuth } from "../lib/auth";
import { assertPublicDestination, fetchPinnedPublicUrl } from "../lib/sourceAdapters";

const router = Router();

const REFERER = "https://vidlink.pro/";
const ORIGIN = "https://vidlink.pro";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124";
const EMBED_PROVIDER_HOSTS = new Set([
  "moviesapi.to",
  "player.cinezo.live",
  "cinesrc.st",
  "peestream.in",
  "flaxmovies.xyz",
  "player.videasy.net",
  "vidsrc-embed.ru",
  "gemma416okl.com",
]);

export function isAllowedEmbedProbeUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.port &&
      EMBED_PROVIDER_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

async function fetchWithValidatedRedirect(rawUrl: string, headers: Record<string, string>) {
  let current = await assertPublicDestination(rawUrl);
  for (let redirects = 0; redirects < 5; redirects++) {
    const response = await fetch(current, {
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) return response;
      current = await assertPublicDestination(new URL(location, current).toString());
      continue;
    }
    return response;
  }
  throw new Error("Too many upstream redirects.");
}

// ── WASM singleton ────────────────────────────────────────────────────────────
let bootPromise: Promise<void> | null = null;

function bootWasm(): Promise<void> {
  if (bootPromise) return bootPromise;
  bootPromise = (async () => {
    throw new Error("Dynamic third-party script execution is disabled.");
  })();
  return bootPromise;
}

async function getVidLinkStream(
  tmdbId: string,
  season?: number,
  episode?: number
): Promise<string> {
  await bootWasm();

  const token = (globalThis as any).getAdv(String(tmdbId));
  if (!token) throw new Error("getAdv returned null");

  const apiUrl =
    season != null
      ? `https://vidlink.pro/api/b/tv/${token}/${season}/${episode ?? 1}?multiLang=1`
      : `https://vidlink.pro/api/b/movie/${token}?multiLang=1`;

  const res = await fetch(apiUrl, {
    headers: { Referer: REFERER, Origin: ORIGIN, "User-Agent": UA },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`VidLink API returned ${res.status}`);

  type VidLinkResponse = { stream?: { playlist?: string } };
  const data = await res.json() as VidLinkResponse;
  const playlist = data?.stream?.playlist;
  if (!playlist) throw new Error("No playlist URL in VidLink response");
  return playlist;
}

// Rewrite all relative/absolute segment and stream URLs in an m3u8
// so they route back through our /api/hls-proxy endpoint.
// Also rewrites URI= attributes inside #EXT-X-MEDIA tags (audio/subtitle tracks).
function rewriteM3u8(body: string, sourceUrl: string): string {
  function toAbsolute(uri: string): string {
    return new URL(uri, sourceUrl).toString();
  }

  return body
    .split("\n")
    .map((line) => {
      const t = line.trim();
      if (!t) return line;

      // Rewrite URI="..." attributes inside HLS tag lines (e.g. #EXT-X-MEDIA, #EXT-X-I-FRAME-STREAM-INF)
      if (t.startsWith("#") && t.includes('URI="')) {
        return line.replace(/URI="([^"]+)"/g, (_match, uri) => {
          const abs = toAbsolute(uri);
          return `URI="/api/hls-proxy?url=${encodeURIComponent(abs)}"`;
        });
      }

      // Plain (non-comment) lines are segment or sub-playlist URLs
      if (!t.startsWith("#")) {
        return `/api/hls-proxy?url=${encodeURIComponent(toAbsolute(t))}`;
      }

      return line;
    })
    .join("\n");
}

// ── Secondary (fallback) stream resolver ────────────────────────────────────────
// Completely independent of VidLink — only called when VidLink fails.
// Uses moviesapi.club, a TMDB-based HLS aggregator, as a silent fallback.
async function getSecondaryStream(
  tmdbId: string,
  season?: number,
  episode?: number
): Promise<string> {
  const endpoint =
    season != null
      ? `https://moviesapi.club/tv/${tmdbId}-${season}-${episode ?? 1}`
      : `https://moviesapi.club/movie/${tmdbId}`;

  const res = await fetch(endpoint, {
    headers: {
      Referer: "https://moviesapi.club/",
      "User-Agent": UA,
      Accept: "application/json, */*",
    },
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) throw new Error(`Secondary source HTTP ${res.status}`);

  // API response shape: { streams: [{ url: "...m3u8...", label: "..." }], ... }
  type StreamEntry = { url?: string; label?: string };
  type SecondaryResponse = { streams?: StreamEntry[] };
  const data = await res.json() as SecondaryResponse;

  const streams: StreamEntry[] = Array.isArray(data?.streams) ? data.streams : [];
  // Prefer highest-quality stream (last entry is typically the highest resolution)
  const stream = streams[streams.length - 1]?.url ?? streams[0]?.url ?? null;
  if (!stream) {
    throw new Error("Secondary source returned no stream URL");
  }
  return stream;
}

router.get("/embed-probe", optionalAuth, async (req, res) => {
  const rawUrl = req.query.url;
  if (typeof rawUrl !== "string" || !isAllowedEmbedProbeUrl(rawUrl)) {
    res.status(400).json({ error: "Unsupported embed provider URL." });
    return;
  }

  try {
    const response = await fetchPinnedPublicUrl(rawUrl, {
      method: "HEAD",
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(4500),
    });
    res.json({ available: response.ok || response.status === 405 });
  } catch {
    logger.warn({ host: new URL(rawUrl).hostname }, "Embed provider HEAD probe failed");
    res.json({ available: false });
  }
});

// ── Route: resolve VidLink stream ──────────────────────────────────────────────
// GET /api/vidlink-stream?tmdbId=550&type=movie
// GET /api/vidlink-stream?tmdbId=1396&type=tv&season=1&episode=1
router.get("/vidlink-stream", optionalAuth, async (req, res) => {
  const { tmdbId, type, season, episode } = req.query as Record<string, string>;

  if (!tmdbId) {
    res.status(400).json({ error: "Missing tmdbId" });
    return;
  }

  const s = season ? parseInt(season, 10) : undefined;
  const e = episode ? parseInt(episode, 10) : undefined;
  const isTV = type === "tv";

  // ── Primary: VidLink ──────────────────────────────────────────────────────────
  try {
    const playlist = await getVidLinkStream(tmdbId, isTV ? s : undefined, isTV ? e : undefined);
    const directPlaylist = await assertPublicDestination(playlist);
    const proxied = `/api/hls-proxy?url=${encodeURIComponent(directPlaylist.toString())}`;
    res.setHeader("Cache-Control", "no-store");
    res.json({ url: proxied });
    return;
  } catch (primaryErr: any) {
    logger.warn({ err: primaryErr.message }, "vidlink-stream primary failed — trying secondary");
  }

  // ── Fallback: secondary source (silent — client sees the same response shape) ─
  try {
    const playlist = await getSecondaryStream(tmdbId, isTV ? s : undefined, isTV ? e : undefined);
    const directPlaylist = await assertPublicDestination(playlist);
    const proxied = `/api/hls-proxy?url=${encodeURIComponent(directPlaylist.toString())}`;
    res.setHeader("Cache-Control", "no-store");
    res.json({ url: proxied });
  } catch (secondaryErr: any) {
    logger.warn({ err: secondaryErr.message }, "secondary source also failed");
    res.status(502).json({ error: "Stream unavailable from all sources" });
  }
});

// ── Route: HLS proxy — rewrites m3u8 playlists, passes segments through ───────
// GET /api/hls-proxy?url=https://cdn.example.com/master.m3u8
router.get("/hls-proxy", optionalAuth, async (req, res) => {
  const raw = req.query.url;
  if (!raw || typeof raw !== "string") {
    res.status(400).json({ error: "Missing ?url=" });
    return;
  }

  let targetUrl: string;
  try {
    targetUrl = new URL(raw).toString();
  } catch {
    res.status(400).json({ error: "Invalid URL" });
    return;
  }

  try {
    const upstreamHeaders: Record<string, string> = {
      Referer: REFERER,
      Origin: ORIGIN,
      "User-Agent": UA,
      Accept: "*/*",
    };
    const range = req.get("range");
    const ifRange = req.get("if-range");
    if (range) upstreamHeaders.Range = range;
    if (ifRange) upstreamHeaders["If-Range"] = ifRange;
    const upstream = await fetchWithValidatedRedirect(targetUrl, upstreamHeaders);

    if (!upstream.ok) {
      res.status(upstream.status).send(`Upstream ${upstream.status}`);
      return;
    }

    const ct = (upstream.headers.get("content-type") || "").toLowerCase();
    const isM3u8 =
      ct.includes("mpegurl") ||
      ct.includes("m3u8") ||
      /\.m3u8?(\?|$)/i.test(targetUrl.split("?")[0]);

    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Range, If-Range");
    res.setHeader("Access-Control-Expose-Headers", "Accept-Ranges, Content-Length, Content-Range");

    if (isM3u8) {
      const text = await upstream.text();
      const rewritten = rewriteM3u8(text, targetUrl);
      res.setHeader("Content-Type", "application/vnd.apple.mpegurl");
      res.send(rewritten);
    } else {
      // Segments / keys / other binary data — stream through
      res.setHeader("Content-Type", ct || "application/octet-stream");
      for (const header of ["accept-ranges", "content-range"]) {
        const value = upstream.headers.get(header);
        if (value) res.setHeader(header, value);
      }
      const cl = upstream.headers.get("content-length");
      if (cl) res.setHeader("Content-Length", cl);
      res.status(upstream.status);

      if (!upstream.body) { res.end(); return; }
      const reader = upstream.body.getReader();
      const pump = async () => {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const ok = res.write(Buffer.from(value));
          if (!ok) await new Promise<void>((r) => res.once("drain", r));
        }
        res.end();
      };
      res.on("close", () => {
        if (!res.writableEnded) void reader.cancel().catch(() => {});
      });
      pump().catch(() => res.end());
    }
  } catch (err: any) {
    logger.warn({ err: err.message }, "hls-proxy error");
    res.status(502).send(err.message);
  }
});

// Pre-warm on server startup so the first real request is fast
bootWasm().catch((err) => logger.warn({ err: err.message }, "WASM pre-warm failed (non-fatal)"));

export default router;
