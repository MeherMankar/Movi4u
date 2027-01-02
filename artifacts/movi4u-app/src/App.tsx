import { lazy, Suspense, useEffect, useRef, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import type { MoviElement } from 'movi-player/react/slim';
import moviWasmUrl from 'movi-player/movi.wasm?url';
import { AlertCircle, ArrowLeft, Check, ChevronLeft, ChevronRight, Lock, Maximize2, PanelTopClose, PanelTopOpen, Play, Share2, Unlock, X, Zap } from 'lucide-react';
import LibraryHome from './components/LibraryHome';
import DiscoverHome from './components/DiscoverHome';
import Navbar from './components/Navbar';
import WatchDetailsSection, { type WatchDetailMeta } from './components/WatchDetailsSection';
import MoreLikeThisSidebar from './components/MoreLikeThisSidebar';
import {
  createLibraryEntry,
  getLibraryEntries,
  recordLibraryPlayback,
  updateLibraryEntry,
  updateLibraryPlayback,
  type LibraryEntry,
} from './lib/library';
import {
  groupSourcesByQuality,
  pickPreferredSource,
  pickRandomSource,
  sourceQuality,
} from './lib/sourceQuality';

const API_BASE = '/api';
const MoviPlayer = lazy(() => import('movi-player/react/slim').then((module) => ({ default: module.MoviPlayer })));

function videoProxyUrl(url: string): string {
  return `${API_BASE}/video-proxy?url=${encodeURIComponent(url)}`;
}

let webTorrentPromise: Promise<any> | null = null;

function loadWebTorrent(): Promise<any> {
  const existing = (window as any).WebTorrent;
  if (existing) return Promise.resolve(existing);
  if (webTorrentPromise) return webTorrentPromise;

  webTorrentPromise = new Promise<any>((resolve, reject) => {
    // webtorrent@1 is a browserify UMD bundle.
    // The UMD wrapper is:
    //   if (typeof exports === "object" && typeof module !== "undefined")
    //     module.exports = f()       ← CJS path (Node / bundler context)
    //   else
    //     g.WebTorrent = f()         ← browser path
    //
    // In a Vite ESM module context, `exports` is NOT defined so the browser
    // path fires correctly and sets window.WebTorrent. However some bundlers
    // or browser extensions inject `exports`, triggering the CJS path.
    //
    // We force the browser global path by temporarily hiding `exports`:
    const savedExports = (window as any).exports;
    const savedModule = (window as any).module;
    (window as any).exports = undefined;
    (window as any).module = undefined;

    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/webtorrent@1/webtorrent.min.js';
    script.async = true;
    script.onload = () => {
      // Restore
      (window as any).exports = savedExports;
      (window as any).module = savedModule;

      const constructor = (window as any).WebTorrent;
      if (typeof constructor === 'function') {
        resolve(constructor);
      } else {
        webTorrentPromise = null;
        reject(new Error('WebTorrent loaded but window.WebTorrent was not set. Please try again.'));
      }
    };
    script.onerror = () => {
      (window as any).exports = savedExports;
      (window as any).module = savedModule;
      webTorrentPromise = null;
      reject(new Error('WebTorrent CDN script failed to load. Check your network connection.'));
    };
    document.head.appendChild(script);
  });

  return webTorrentPromise;
}

function importedVideoMimeType(source: string): string {
  const extension = source.split('.').pop()?.toLowerCase() || '';
  return ({
    avi: 'video/x-msvideo',
    m4v: 'video/mp4',
    mkv: 'video/x-matroska',
    mov: 'video/quicktime',
    mp4: 'video/mp4',
    mpeg: 'video/mpeg',
    mpg: 'video/mpeg',
    ogv: 'video/ogg',
    ts: 'video/mp2t',
    webm: 'video/webm',
  } as Record<string, string>)[extension] || 'application/octet-stream';
}

function posterUrl(poster: string, size: string): string {
  if (!poster) return '';
  return poster.startsWith('http')
    ? poster
    : `https://image.tmdb.org/t/p/${size}${poster}`;
}

// ── API helpers ────────────────────────────────────────────────────────────────

async function resolveVidLink(p: {
  tmdbId: string; type: string; season?: number; episode?: number;
}): Promise<string | null> {
  const qs = new URLSearchParams({ tmdbId: p.tmdbId, type: p.type });
  if (p.season  != null) qs.set('season',  String(p.season));
  if (p.episode != null) qs.set('episode', String(p.episode));
  try {
    const res = await fetch(`${API_BASE}/vidlink-stream?${qs}`, { signal: AbortSignal.timeout(25000) });
    if (!res.ok) return null;
    const d = await res.json();
    return d.url ?? null;
  } catch { return null; }
}

async function resolveSflixUrl(p: {
  title: string; type: string; season?: number; episode?: number;
}): Promise<string | null> {
  const qs = new URLSearchParams({ title: p.title, type: p.type });
  if (p.season  != null) qs.set('season',  String(p.season));
  if (p.episode != null) qs.set('episode', String(p.episode));
  try {
    const res = await fetch(`${API_BASE}/sflix-url?${qs}`, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    const d = await res.json();
    return d.url ?? null;
  } catch { return null; }
}

async function resolveRD(p: {
  imdbId?: string; tmdbId?: string; type: string; season?: number; episode?: number;
}): Promise<{ url: string; quality: string } | null> {
  const qs = new URLSearchParams({ type: p.type });
  if (p.imdbId) qs.set('imdbId', p.imdbId);
  if (p.tmdbId) qs.set('tmdbId', p.tmdbId);
  if (p.season  != null) qs.set('season',  String(p.season));
  if (p.episode != null) qs.set('episode', String(p.episode));
  try {
    const res = await fetch(`${API_BASE}/resolve-stream?${qs}`, { signal: AbortSignal.timeout(30000) });
    if (!res.ok) return null;
    const d = await res.json();
    return d.url ? { url: d.url, quality: d.quality ?? 'HD' } : null;
  } catch { return null; }
}

interface RegisteredSourceOption {
  id: string;
  provider?: string | null;
  sourceType?: string | null;
  label?: string | null;
  originalFilename?: string | null;
  quality?: string | null;
  resolution?: string | null;
  language?: string | null;
  audioLanguages?: string[];
  container?: string | null;
  fileSize?: number | null;
  format?: string | null;
  mimeType?: string | null;
  codec?: string | null;
  bitrate?: number | null;
  duration?: number | null;
  telegramUrl?: string | null;
  supportsStreaming?: boolean | null;
  streamable?: boolean | null;
  originUrl?: string | null;
  torrentMagnet?: string | null;
}

interface BrowserTorrentSource {
  id: string;
  quality: string;
  magnetUri: string;
  label: string;
}

interface RegisteredQualityRendition {
  source: RegisteredSourceOption;
  src: string;
  fallbackSrc?: string | null;
  mimeType: string;
  playbackToken: string;
  height: number;
}

function browserTorrentSources(sources: RegisteredSourceOption[]): BrowserTorrentSource[] {
  return sources.flatMap((source) =>
    source.provider === "torrent" && source.torrentMagnet
      ? [{
          id: source.id,
          quality: source.quality || source.resolution || "Torrent",
          magnetUri: source.torrentMagnet,
          label: source.label || source.quality || source.resolution || "Torrent",
        }]
      : []
  );
}

function browserCompatibleMagnet(magnetUri: string, name: string): string {
  const source = new URL(magnetUri);
  const topic = source.searchParams.getAll("xt").find((value) => /^urn:btih:/i.test(value));
  if (!topic) throw new Error("Torrent magnet has no BitTorrent info hash.");
  const magnet = new URLSearchParams({ xt: topic, dn: name });
  magnet.append("tr", "wss://tracker.openwebtorrent.com");
  magnet.append("tr", "wss://tracker.btorrent.xyz");
  return `magnet:?${magnet.toString()}`;
}

function moviSourceMimeType(mimeType: string, source: RegisteredSourceOption | null): string {
  const declaredType = String(mimeType || '').toLowerCase();
  if (declaredType.startsWith('video/') && declaredType !== 'video/object') return declaredType;

  const container = String(source?.container || source?.originalFilename?.split('.').pop() || '').toLowerCase();
  return ({
    avi: 'video/x-msvideo',
    m4v: 'video/mp4',
    mkv: 'video/x-matroska',
    matroska: 'video/x-matroska',
    mov: 'video/quicktime',
    mp4: 'video/mp4',
    mpeg: 'video/mpeg',
    mpg: 'video/mpeg',
    ogv: 'video/ogg',
    ts: 'video/mp2t',
    webm: 'video/webm',
  } as Record<string, string>)[container] || declaredType || 'application/octet-stream';
}

function registeredSourceHeight(source: RegisteredSourceOption): number {
  const match = /^(\d{3,4})p$/.exec(sourceQuality(source).key);
  return match ? Number(match[1]) : 0;
}

function sourceDescription(source: RegisteredSourceOption): string {
  return [
    source.codec,
    source.quality,
    source.resolution,
    source.label,
    source.originalFilename,
    source.format,
    source.container,
    source.mimeType,
  ].filter(Boolean).join(" ");
}

function registeredSourceCodec(source: RegisteredSourceOption): { label: string; codec: string } | null {
  const description = sourceDescription(source);
  if (/\b(?:hevc|h\.?265|x265|hvc1|hev1)\b/i.test(description)) return { label: "HEVC", codec: "hvc1" };
  if (/\b(?:av1|av01)\b/i.test(description)) return { label: "AV1", codec: "av01" };
  if (/\b(?:h\.?264|x264|avc1|avc)\b/i.test(description)) return { label: "H.264", codec: "avc1" };
  if (/\bvp9\b/i.test(description)) return { label: "VP9", codec: "vp09" };
  if (/\bvp8\b/i.test(description)) return { label: "VP8", codec: "vp08" };
  return null;
}

function registeredSourceProfile(source: RegisteredSourceOption): string | null {
  const description = sourceDescription(source);
  if (/\b(?:dolby[\s._-]?vision|dovi)\b/i.test(description)) return "Dolby Vision";
  if (/\bhdr10\+?\b/i.test(description)) return "HDR10";
  if (/\bhdr\b/i.test(description)) return "HDR";
  if (/\b(?:hq|high[\s._-]?quality)\b/i.test(description)) return "HQ";
  return null;
}

function registeredSourceBandwidth(source: RegisteredSourceOption, runtimeMinutes: number | null = null): number | null {
  if (Number.isFinite(source.bitrate) && (source.bitrate || 0) > 0) return Math.round(source.bitrate!);
  const duration = Number.isFinite(source.duration) && (source.duration || 0) > 0
    ? source.duration!
    : runtimeMinutes && runtimeMinutes > 0
    ? runtimeMinutes * 60
    : 0;
  if (Number.isFinite(source.fileSize) && (source.fileSize || 0) > 0 && duration > 0) {
    return Math.round(source.fileSize! * 8 / duration);
  }
  return null;
}

function registeredSourceVariantKey(source: RegisteredSourceOption): string {
  const bandwidth = registeredSourceBandwidth(source);
  const fileSizeBucket = source.fileSize && source.fileSize > 0
    ? Math.round(source.fileSize / 100_000_000)
    : "";
  return [
    sourceQuality(source).key,
    registeredSourceProfile(source) || "",
    registeredSourceCodec(source)?.label || "",
    bandwidth ? Math.round(bandwidth / 100_000) : fileSizeBucket,
  ].join("|");
}

function registeredSourceRenditionLabel(source: RegisteredSourceOption, runtimeMinutes: number | null): string {
  const variant = [registeredSourceProfile(source), registeredSourceCodec(source)?.label].filter(Boolean);
  const label = [sourceQuality(source).label, ...variant].join(" ");
  const bandwidth = registeredSourceBandwidth(source, runtimeMinutes);
  return bandwidth ? `${label} · ${(bandwidth / 1_000_000).toFixed(1)} Mbps` : label;
}

function estimatedSourceBandwidth(
  source: RegisteredSourceOption,
  height: number,
  runtimeMinutes: number | null,
): number {
  const measuredBandwidth = registeredSourceBandwidth(source, runtimeMinutes);
  if (measuredBandwidth) return measuredBandwidth;
  if (height >= 2160) return 18_000_000;
  if (height >= 1440) return 9_000_000;
  if (height >= 1080) return 5_500_000;
  if (height >= 720) return 3_000_000;
  if (height >= 480) return 1_500_000;
  return 800_000;
}

function applyFixedQualityDefault(): void {
  const migrationKey = "movi4u:quality-fixed-default-v3";
  try {
    if (window.localStorage.getItem(migrationKey) === null) {
      window.localStorage.setItem("movi:quality-auto", "0");
      window.localStorage.setItem(migrationKey, "1");
    }
  } catch (error) {
    console.warn("Could not set fixed quality as the default preference.", error);
  }
}

applyFixedQualityDefault();

async function authorizeRegisteredSource(
  resolvedMediaId: string,
  sources: RegisteredSourceOption[],
  source: RegisteredSourceOption,
): Promise<RegisteredQualityRendition | null> {
  const csrf = document.cookie.split('; ').find((entry) => entry.startsWith('movi4u_csrf='))?.split('=')[1] || '';
  const response = await fetch(`${API_BASE}/media/${encodeURIComponent(resolvedMediaId)}/playback`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
    },
    body: JSON.stringify({ sourceId: source.id }),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) {
    console.warn(`Could not authorize quality source ${source.id}: HTTP ${response.status}.`);
    return null;
  }

  const playback = await response.json();
  const streamUrl = typeof playback.streamUrl === 'string' ? playback.streamUrl : '';
  if (!streamUrl || !['direct', 'telegram'].includes(playback.playbackType)) {
    console.warn("Playback authorization did not return a supported stream URL.");
    return null;
  }
  const directProvider = playback.provider === 'direct';
  const activeSource = sources.find((item) => item.id === playback.sourceId) || source;
  const requestedHeight = registeredSourceHeight(source);
  if (requestedHeight > 0 && registeredSourceHeight(activeSource) !== requestedHeight) {
    console.warn(`Playback authorization changed quality from ${requestedHeight}p to ${registeredSourceHeight(activeSource)}p.`);
    return null;
  }

  const directPlay = playback.directPlay as { url: string; mimeType: string | null; supportsRange: boolean } | null | undefined;
  const relaySrc = new URL(streamUrl, window.location.origin).toString();
  const src = directProvider && directPlay?.url ? directPlay.url : relaySrc;

  return {
    source: { ...activeSource, supportsStreaming: true },
    src,
    fallbackSrc: directProvider && directPlay?.url ? relaySrc : null,
    mimeType: playback.mimeType || 'video/mp4',
    playbackToken: typeof playback.playbackToken === 'string' ? playback.playbackToken : '',
    height: registeredSourceHeight(activeSource),
  };
}

async function resolveRegisteredQualityRenditions(
  resolvedMediaId: string,
  sources: RegisteredSourceOption[],
  activeRendition: RegisteredQualityRendition,
): Promise<RegisteredQualityRendition[]> {
  const variants = new Map<string, RegisteredSourceOption[]>();
  for (const source of sources.filter((item) =>
    item.supportsStreaming === true &&
    registeredSourceHeight(item) > 0
  )) {
    const key = registeredSourceVariantKey(source);
    const group = variants.get(key);
    if (group) group.push(source);
    else variants.set(key, [source]);
  }
  if (variants.size < 2) return [activeRendition];

  const activeKey = registeredSourceVariantKey(activeRendition.source);
  const pending = [...variants.entries()]
    .filter(([key]) => key !== activeKey)
    .map(([, group]) => pickRandomSource(group))
    .filter((source): source is RegisteredSourceOption => source !== null);
  const resolved = await Promise.all(pending.map(async (source) => {
    try {
      return await authorizeRegisteredSource(resolvedMediaId, sources, source);
    } catch (error) {
      console.warn(`Could not prepare Auto quality source ${source.id}.`, error);
      return null;
    }
  }));
  const unique = new Map<string, RegisteredQualityRendition>();
  for (const rendition of [activeRendition, ...resolved]) {
    if (!rendition || rendition.height <= 0) continue;
    // Variant identity must include the visible profile/codec label. A coarse
    // variant key can otherwise collapse two genuinely different manual choices
    // (for example "HQ HEVC" and plain "HEVC") that share the same bitrate.
    const key = [
      registeredSourceVariantKey(rendition.source),
      registeredSourceRenditionLabel(rendition.source, null),
    ].join("|");
    if (!unique.has(key)) unique.set(key, rendition);
  }
  return [...unique.values()].sort((left, right) =>
    right.height - left.height ||
    (registeredSourceBandwidth(right.source) || 0) - (registeredSourceBandwidth(left.source) || 0) ||
    registeredSourceRenditionLabel(left.source, null).localeCompare(registeredSourceRenditionLabel(right.source, null))
  );
}

async function resolveRegisteredSources(tmdbId: string, type: string, sourceId?: string, mediaId?: string) {
  try {
    const lookup = await fetch(mediaId
      ? `${API_BASE}/media/${encodeURIComponent(mediaId)}/sources`
      : `${API_BASE}/media/by-tmdb/${encodeURIComponent(tmdbId)}/${encodeURIComponent(type === 'tv' ? 'tv' : 'movie')}`, {
      credentials: 'include',
      signal: AbortSignal.timeout(10000),
    });
    if (!lookup.ok) return null;
    const data = await lookup.json();
    const resolvedMediaId = (data?.media?.id as string | undefined) || mediaId;
    const sources = (data?.sources as RegisteredSourceOption[] | undefined) || [];
    const streamSources = sources.filter((item) =>
      item.provider !== "torrent" &&
      (item.supportsStreaming === true || item.streamable === true)
    );
    const directSources = streamSources.filter((item) => item.provider === 'direct');
    const preferredSources = directSources.length ? directSources : streamSources;
    const defaultSource = preferredSources[0];
    const defaultQualitySources = defaultSource
      ? preferredSources.filter((item) => sourceQuality(item).key === sourceQuality(defaultSource).key)
      : [];
    const source = sourceId
      ? sources.find((item) => item.id === sourceId && item.provider !== "torrent")
      : pickPreferredSource(defaultQualitySources);
    if (!resolvedMediaId) return null;
    if (!source?.id) {
      if (!browserTorrentSources(sources).length) return null;
      return {
        resolvedMediaId,
        playbackToken: "",
        src: "",
        mimeType: "video/mp4",
        sources,
        activeSource: null,
        rendition: null,
      };
    }

    const rendition = await authorizeRegisteredSource(resolvedMediaId, sources, source);
    if (!rendition) return null;
    const resolvedSources = sources.map((item) =>
      item.id === rendition.source.id ? { ...item, supportsStreaming: true } : item
    );
    return {
      resolvedMediaId,
      playbackToken: rendition.playbackToken,
      src: rendition.src,
      mimeType: rendition.mimeType,
      sources: resolvedSources,
      activeSource: rendition.source,
      rendition,
    };
  } catch (error) {
    console.warn("Could not resolve a registered playback source.", error);
    return null;
  }
}

// ── TMDB series types ──────────────────────────────────────────────────────────

interface SeasonInfo {
  season_number: number;
  name: string;
  episode_count: number;
  poster_path: string | null;
}

interface EpisodeInfo {
  episode_number: number;
  name: string;
  overview: string;
  still_path: string | null;
  runtime: number | null;
}

async function fetchSeriesInfo(tmdbId: string): Promise<SeasonInfo[]> {
  try {
    const r = await fetch(`${API_BASE}/series-info?tmdbId=${tmdbId}`, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) return [];
    const d = await r.json();
    return d.seasons ?? [];
  } catch { return []; }
}

async function fetchSeasonEpisodes(tmdbId: string, season: number): Promise<EpisodeInfo[]> {
  try {
    const r = await fetch(`${API_BASE}/season-episodes?tmdbId=${tmdbId}&season=${season}`, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) return [];
    const d = await r.json();
    return d.episodes ?? [];
  } catch { return []; }
}

// ── Stage Helper Screens ───────────────────────────────────────────────────────

function Spinner({ size = 40, color = 'var(--mov-accent)' }: { size?: number; color?: string }) {
  return (
    <div style={{
      width: size, height: size,
      border: '3px solid rgba(255,255,255,0.08)',
      borderTopColor: color, borderRadius: '50%',
      animation: 'spin 0.75s linear infinite', flexShrink: 0,
    }} />
  );
}

function StageBg({ image }: { image: string }) {
  return image ? (
    <div
      className="watch-stage-bg"
      style={{ backgroundImage: `url(${posterUrl(image, 'w1280')})` }}
      aria-hidden="true"
    />
  ) : null;
}

function StageLoading({ backdrop, title }: { backdrop: string; title: string }) {
  return (
    <div className="watch-stage-state">
      <StageBg image={backdrop} />
      <div className="watch-stage-scrim" />
      <div className="watch-stage-state-body">
        <div className="cine-spinner" />
        <div className="watch-stage-state-title">Loading stream…</div>
        {title ? <div className="watch-stage-state-sub">{title}</div> : null}
      </div>
    </div>
  );
}

function StageError({ backdrop, title, onRetry }: { backdrop: string; title: string; onRetry: () => void }) {
  return (
    <div className="watch-stage-state">
      <StageBg image={backdrop} />
      <div className="watch-stage-scrim" />
      <div className="watch-stage-state-body">
        <div className="cine-error-icon">
          <AlertCircle size={22} strokeWidth={1.5} color="var(--mov-accent-ink)" aria-hidden="true" />
        </div>
        <div className="watch-stage-state-title">No playable source</div>
        {title ? <div className="watch-stage-state-sub">{title}</div> : null}
        <div className="watch-stage-state-actions">
          <button type="button" className="m4u-btn-primary is-compact" onClick={onRetry}>
            Try again
          </button>
          <a className="m4u-btn-secondary is-compact" href={import.meta.env.BASE_URL}>
            Back to catalog
          </a>
        </div>
      </div>
    </div>
  );
}

// ── Inline Iframe Player ───────────────────────────────────────────────────────

interface IframePlayerProps {
  src: string;
  title: string;
  backdrop: string;
  year: string;
  isTV: boolean;
  currentSeason: number;
  currentEpisode: number;
  theaterMode: boolean;
  onToggleTheaterMode: () => void;
}

function TheaterModeButton({
  theaterMode,
  onToggle,
}: {
  theaterMode: boolean;
  onToggle: () => void;
}) {
  const label = theaterMode ? 'Exit theater mode' : 'Enter theater mode';
  return (
    <button
      type="button"
      className="watch-player-icon-btn"
      onClick={onToggle}
      aria-label={label}
      aria-pressed={theaterMode}
      title={label}
    >
      {theaterMode ? <PanelTopClose size={15} /> : <PanelTopOpen size={15} />}
    </button>
  );
}

function IframePlayer({
  src, title, backdrop, year, isTV, currentSeason, currentEpisode,
  theaterMode, onToggleTheaterMode,
}: IframePlayerProps) {
  const [started, setStarted] = useState(false);
  const [copied, setCopied] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setStarted(false);
  }, [title, year, isTV, currentSeason, currentEpisode]);

  const handleShare = () => {
    void navigator.clipboard?.writeText(window.location.href).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }).catch(() => {});
  };

  const handleFullscreen = () => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else {
      void el.requestFullscreen?.().catch(() => {});
    }
  };

  const subline = [
    year,
    isTV ? `S${String(currentSeason).padStart(2, '0')} · E${String(currentEpisode).padStart(2, '0')}` : '',
  ].filter(Boolean).join(' · ');

  return (
    <div ref={stageRef} className="watch-iframe-wrap">
      {!started ? (
        <div className="watch-stage-state">
          <StageBg image={backdrop} />
          <div className="watch-stage-scrim" />

          <div className="watch-player-topbar is-visible">
            <a href={import.meta.env.BASE_URL} className="watch-player-icon-btn" aria-label="Back to catalog">
              <ArrowLeft size={16} />
            </a>
            <div className="watch-player-title-group">
              <div className="watch-player-title">{title || 'Untitled'}</div>
              {subline ? <div className="watch-player-sub">{subline}</div> : null}
            </div>
            <div className="watch-player-top-actions">
              <TheaterModeButton theaterMode={theaterMode} onToggle={onToggleTheaterMode} />
              <button type="button" className="watch-player-icon-btn" onClick={handleShare} aria-label="Share title">
                {copied ? <Check size={15} /> : <Share2 size={15} />}
              </button>
            </div>
          </div>

          <button
            type="button"
            className="watch-center-play-btn"
            onClick={() => setStarted(true)}
            aria-label={`Play ${title}`}
          >
            <Play size={26} fill="currentColor" />
          </button>

        </div>
      ) : (
        <>
          <iframe
            src={src}
            allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
            allowFullScreen
            referrerPolicy="no-referrer"
            className="watch-iframe"
          />
          <div className="watch-iframe-floating-actions">
            <TheaterModeButton theaterMode={theaterMode} onToggle={onToggleTheaterMode} />
            <button type="button" className="watch-player-icon-btn" onClick={handleFullscreen} aria-label="Fullscreen">
              <Maximize2 size={15} />
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// ── Episode Panel ──────────────────────────────────────────────────────────────

interface EpisodePanelProps {
  tmdbId: string;
  currentSeason: number;
  currentEpisode: number;
  onSelect: (season: number, episode: number) => void;
  onClose: () => void;
}

function EpisodePanel({ tmdbId, currentSeason, currentEpisode, onSelect, onClose }: EpisodePanelProps) {
  const [seasons, setSeasons] = useState<SeasonInfo[]>([]);
  const [episodes, setEpisodes] = useState<EpisodeInfo[]>([]);
  const [viewSeason, setViewSeason] = useState<number | null>(null);
  const [loadingSeasons, setLoadingSeasons] = useState(true);
  const [loadingEps, setLoadingEps] = useState(false);
  const episodeRequestIdRef = useRef(0);

  useEffect(() => {
    let active = true;
    setLoadingSeasons(true);
    fetchSeriesInfo(tmdbId).then(s => {
      if (!active) return;
      setSeasons(s);
      setLoadingSeasons(false);
    });
    return () => {
      active = false;
      episodeRequestIdRef.current += 1;
    };
  }, [tmdbId]);

  const openSeason = useCallback((sn: number) => {
    const requestId = ++episodeRequestIdRef.current;
    setViewSeason(sn);
    setEpisodes([]);
    setLoadingEps(true);
    fetchSeasonEpisodes(tmdbId, sn).then(eps => {
      if (episodeRequestIdRef.current !== requestId) return;
      setEpisodes(eps);
      setLoadingEps(false);
    });
  }, [tmdbId]);

  return (
    <div
      onClick={onClose}
      className="cine-ep-overlay"
      style={{
        position: 'absolute', inset: 0, zIndex: 100,
        background: 'rgba(0,0,0,0.6)',
        display: 'flex', alignItems: 'stretch', justifyContent: 'flex-end',
        backdropFilter: 'blur(2px)',
      }}
    >
      <div
        onClick={e => e.stopPropagation()}
        className="cine-ep-panel"
        style={{
          width: 'min(360px, 94%)',
          background: 'rgba(10,12,18,0.98)',
          display: 'flex', flexDirection: 'column',
          overflowY: 'hidden',
          borderLeft: '1px solid rgba(255,255,255,0.08)',
          boxShadow: '-12px 0 48px rgba(0,0,0,0.7)',
        }}
      >
        <div className="cine-ep-header">
          {viewSeason !== null && (
            <button onClick={() => setViewSeason(null)} className="cine-ep-header-btn cine-top-btn" aria-label="Back to seasons">
              <ChevronLeft size={16} strokeWidth={1.5} aria-hidden="true" />
            </button>
          )}
          <span className="cine-ep-header-title">
            {viewSeason !== null
              ? (seasons.find(s => s.season_number === viewSeason)?.name ?? `Season ${viewSeason}`)
              : 'Seasons'}
          </span>
          <button onClick={onClose} className="cine-ep-header-btn cine-top-btn" aria-label="Close episodes" style={{ color: 'rgba(255,255,255,0.68)' }}>
            <X size={16} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: '6px 0' }}>
          {viewSeason === null ? (
            loadingSeasons ? (
              <div style={{ display: 'flex', justifyContent: 'center', padding: 36 }}>
                <div className="cine-spinner-sm" />
              </div>
            ) : seasons.length === 0 ? (
              <div style={{ color: 'rgba(255,255,255,0.3)', textAlign: 'center', padding: '36px 24px', fontSize: 13 }}>
                No season data available
              </div>
            ) : (
              seasons.map(s => (
                <button
                  key={s.season_number}
                  onClick={() => openSeason(s.season_number)}
                  className="cine-season-item"
                  style={{
                    width: '100%', display: 'flex', alignItems: 'center', gap: 14,
                    padding: '12px 16px',
                    background: s.season_number === currentSeason ? 'rgba(var(--mov-accent-rgb),0.1)' : 'transparent',
                    border: 'none', borderBottom: '1px solid rgba(255,255,255,0.04)',
                    cursor: 'pointer', textAlign: 'left',
                  }}
                >
                  <div style={{
                    width: 40, height: 58, borderRadius: 5, overflow: 'hidden', flexShrink: 0,
                    border: s.season_number === currentSeason
                      ? '1.5px solid rgba(var(--mov-accent-rgb),0.6)' : '1px solid rgba(255,255,255,0.08)',
                    boxShadow: '0 2px 8px rgba(0,0,0,0.5)',
                  }}>
                    {s.poster_path ? (
                      <img
                        src={`https://image.tmdb.org/t/p/w92${s.poster_path}`}
                        alt=""
                        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                      />
                    ) : (
                      <div className="cine-skeleton" style={{ width: '100%', height: '100%' }} />
                    )}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{
                      fontWeight: 700, fontSize: 14,
                      color: s.season_number === currentSeason ? 'var(--mov-accent)' : '#f0f0f0',
                      overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                    }}>{s.name}</div>
                    <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.35)', marginTop: 3 }}>
                      {s.episode_count} {s.episode_count === 1 ? 'episode' : 'episodes'}
                    </div>
                  </div>
                  {s.season_number === currentSeason && (
                    <div style={{
                      fontSize: 9, fontWeight: 800, letterSpacing: 0.8,
                      color: 'var(--mov-accent)', flexShrink: 0,
                    }}>Now</div>
                  )}
                  <ChevronRight size={16} strokeWidth={1.5} color="rgba(255,255,255,0.32)" style={{ flexShrink: 0 }} aria-hidden="true" />
                </button>
              ))
            )
          ) : (
            loadingEps ? (
              <div style={{ display: 'flex', justifyContent: 'center', padding: 36 }}>
                <div className="cine-spinner-sm" />
              </div>
            ) : episodes.length === 0 ? (
              <div style={{ color: 'rgba(255,255,255,0.3)', textAlign: 'center', padding: '36px 24px', fontSize: 13 }}>
                No episode data available
              </div>
            ) : (
              episodes.map(ep => {
                const isActive = viewSeason === currentSeason && ep.episode_number === currentEpisode;
                return (
                  <button
                    key={ep.episode_number}
                    onClick={() => { onSelect(viewSeason!, ep.episode_number); onClose(); }}
                    className="cine-ep-item"
                    style={{
                      width: '100%', display: 'flex', alignItems: 'flex-start', gap: 12,
                      padding: '12px 16px',
                      background: isActive ? 'rgba(var(--mov-accent-rgb),0.12)' : 'transparent',
                      border: 'none', borderBottom: '1px solid rgba(255,255,255,0.04)',
                      cursor: 'pointer', textAlign: 'left',
                    }}
                  >
                    <div style={{
                      width: 32, flexShrink: 0, paddingTop: ep.still_path ? 0 : 2,
                      fontWeight: 800, fontSize: 13, fontVariantNumeric: 'tabular-nums',
                      color: isActive ? 'var(--mov-accent)' : 'rgba(255,255,255,0.25)',
                    }}>
                      {String(ep.episode_number).padStart(2, '0')}
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      {ep.still_path ? (
                        <div style={{
                          position: 'relative', width: '100%', aspectRatio: '16/9',
                          borderRadius: 6, overflow: 'hidden', marginBottom: 8,
                          border: isActive ? '1.5px solid rgba(var(--mov-accent-rgb),0.5)' : '1px solid rgba(255,255,255,0.06)',
                          boxShadow: '0 2px 8px rgba(0,0,0,0.4)',
                        }}>
                          <img
                            src={`https://image.tmdb.org/t/p/w300${ep.still_path}`}
                            alt=""
                            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                          />
                        </div>
                      ) : (
                        <div className="cine-skeleton" style={{
                          width: '100%', aspectRatio: '16/9', borderRadius: 6, marginBottom: 8,
                        }} />
                      )}
                      <div style={{
                        fontWeight: isActive ? 700 : 500, fontSize: 13,
                        color: isActive ? '#fff' : 'rgba(255,255,255,0.75)',
                        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                        lineHeight: 1.3,
                      }}>{ep.name}</div>
                      {ep.runtime && (
                        <div style={{ fontSize: 11, color: 'rgba(255,255,255,0.3)', marginTop: 3 }}>
                          {ep.runtime} min
                        </div>
                      )}
                    </div>
                  </button>
                );
              })
            )
          )}
        </div>
      </div>
    </div>
  );
}

// ── Movi Player theater surface ────────────────────────────────────────────────

interface PlayerProps {
  theaterMode: boolean;
  onToggleTheaterMode: () => void;
  mediaId?: string;
  playbackToken?: string;
  hlsSrc?: string;
  directSrc?: string;
  directMimeType: string;
  p2pVideoRef: React.RefObject<HTMLVideoElement | null>;
  poster: string;
  backdrop: string;
  title: string;
  year: string;
  canP2P: boolean;
  p2pActive: boolean;
  p2pMessage: string;
  p2pProgress: number;
  p2pSpeed: number;
  onP2P?: () => void;
  qualities: BrowserTorrentSource[];
  activeQ: string;
  onQuality: (sourceId: string) => void;
  isTV: boolean;
  currentSeason: number;
  currentEpisode: number;
  hasNextEpisode: boolean;
  onNextEpisode?: () => void;
  onOpenEpisodes?: () => void;
  showEpisodePanel: boolean;
  tmdbId: string;
  onSelectEpisode: (s: number, e: number) => void;
  onCloseEpisodePanel: () => void;
  autoFullscreen?: boolean;
  onAutoFsDone?: () => void;
  initialPosition: number;
  onPlaybackUpdate: (position: number, duration: number) => void;
  onRetry: () => void;
  registeredSources: RegisteredSourceOption[];
  activeRegisteredSource: RegisteredSourceOption | null;
  qualityRenditions: RegisteredQualityRendition[];
  runtimeMinutes: number | null;
  onRegisteredRenditionActive: (rendition: RegisteredQualityRendition) => void;
  onRegisteredSourceRelayFallback: (sourceIds: string[], activeFallbackSrc: string) => void;
  onRegisteredSourceSelect: (source: RegisteredSourceOption) => Promise<boolean | undefined> | boolean | undefined;
}

function CinePlayer(props: PlayerProps) {
  const {
    theaterMode, onToggleTheaterMode,
    mediaId, playbackToken, hlsSrc, directSrc, directMimeType, p2pVideoRef, poster, backdrop, title, year,
    canP2P, p2pActive, p2pMessage, p2pProgress, p2pSpeed, onP2P, qualities, activeQ, onQuality,
    isTV, currentSeason, currentEpisode, hasNextEpisode, onNextEpisode, onOpenEpisodes,
    showEpisodePanel, tmdbId, onSelectEpisode, onCloseEpisodePanel,
    autoFullscreen, onAutoFsDone,
    initialPosition,
    onPlaybackUpdate,
    onRetry,
    registeredSources, activeRegisteredSource, qualityRenditions, runtimeMinutes,
    onRegisteredRenditionActive, onRegisteredSourceRelayFallback, onRegisteredSourceSelect,
  } = props;

  const playerRef = useRef<MoviElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const [lockControlTarget, setLockControlTarget] = useState<HTMLElement | null>(null);
  const failedSourceIdsRef = useRef(new Set<string>());
  const failedPlaybackSourceIdsRef = useRef(new Set<string>());
  const expiredLinkRefreshAttemptedRef = useRef(new Set<string>());
  const failedSourceQualityRef = useRef('');
  const relayFallbackAttemptedSourceIdsRef = useRef(new Set<string>());
  const sourceFallbackInProgressRef = useRef(false);
  const softwareAttemptedSourceIdRef = useRef<string | null>(null);
  const [playbackError, setPlaybackError] = useState(false);
  const [playerErrorDisplay, setPlayerErrorDisplay] = useState({
    title: "Playback error",
    message: "The link is no longer valid.",
    canRetry: true,
  });
  const [controlsLocked, setControlsLocked] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [copied, setCopied] = useState(false);
  const [subtitleTracks, setSubtitleTracks] = useState<Array<{ id: string; language: string; label: string; default?: boolean }>>([]);
  const [selectedSubtitle, setSelectedSubtitle] = useState<string | "off">("off");
  const controlsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSavedPositionRef = useRef(0);
  const lastPlaybackPositionRef = useRef<number | null>(null);
  const resumePendingRef = useRef(false);

  useEffect(() => {
    let active = true;
    setSubtitleTracks([]);
    setSelectedSubtitle("off");
    if (!mediaId) return () => { active = false; };
    fetch(`${API_BASE}/media/${encodeURIComponent(mediaId)}/subtitles?token=${encodeURIComponent(playbackToken || "")}`, { credentials: "include" })
      .then((response) => response.ok ? response.json() : { tracks: [] })
      .then((data) => {
        if (!active) return;
        const tracks = Array.isArray(data.tracks) ? data.tracks : [];
        setSubtitleTracks(tracks);
        const defaultTrack = tracks.find((track: { default?: boolean }) => track.default) || tracks[0];
        setSelectedSubtitle(defaultTrack?.id || "off");
      })
      .catch(() => {
        if (active) setSubtitleTracks([]);
      });
    return () => { active = false; };
  }, [mediaId, playbackToken]);

  useEffect(() => { setPlaybackError(false); }, [hlsSrc, directSrc]);

  const revealControls = useCallback(() => {
    setControlsVisible(true);
    if (controlsTimerRef.current) clearTimeout(controlsTimerRef.current);
    controlsTimerRef.current = controlsLocked
      ? null
      : setTimeout(() => setControlsVisible(false), 3500);
  }, [controlsLocked]);

  const handlePlayerKeyDown = useCallback((event: KeyboardEvent) => {
    const player = p2pActive ? p2pVideoRef.current : playerRef.current;
    if (!player || event.altKey || event.ctrlKey || event.metaKey) return;

    const path = event.composedPath();
    const unlockTarget = path.some((node) =>
      node instanceof Element && node.matches('.movi-player-lock-btn, .watch-player-lock-btn'),
    );
    if (controlsLocked && !unlockTarget) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (unlockTarget || path.some((node) =>
      node instanceof Element &&
      node.matches('button, a[href], input, textarea, select, [role="button"], [role="slider"], [contenteditable="true"]'),
    )) return;

    const key = event.key.toLowerCase();
    let handled = true;
    if ((key === ' ' || key === 'k') && !event.repeat) {
      if (player.paused) void player.play().catch(() => setPlaybackError(true));
      else player.pause();
    } else if (key === 'arrowleft' || key === 'j' || key === 'arrowright' || key === 'l') {
      if (!Number.isFinite(player.currentTime)) return;
      const direction = key === 'arrowleft' || key === 'j' ? -1 : 1;
      const distance = key === 'j' || key === 'l' ? 10 : 5;
      const duration = Number.isFinite(player.duration) ? player.duration : Infinity;
      player.currentTime = Math.max(0, Math.min(duration, player.currentTime + direction * distance));
    } else if (key === 'arrowup' || key === 'arrowdown') {
      const direction = key === 'arrowup' ? 1 : -1;
      player.volume = Math.max(0, Math.min(1, player.volume + direction * 0.05));
    } else if (key === 'm' && !event.repeat) {
      player.muted = !player.muted;
    } else {
      handled = false;
    }

    if (handled) {
      event.preventDefault();
      event.stopPropagation();
      revealControls();
    }
  }, [controlsLocked, p2pActive, p2pVideoRef, revealControls]);

  useEffect(() => {
    revealControls();
    return () => {
      if (controlsTimerRef.current) clearTimeout(controlsTimerRef.current);
    };
  }, [revealControls]);

  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    shell.addEventListener('keydown', handlePlayerKeyDown, true);
    return () => shell.removeEventListener('keydown', handlePlayerKeyDown, true);
  }, [handlePlayerKeyDown]);

  const handleShare = () => {
    void navigator.clipboard?.writeText(window.location.href).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }).catch(() => {});
  };

  const sendPlaybackTelemetry = useCallback((
    event: "startup" | "waiting" | "playing" | "error" | "qualitychange",
    details: { quality?: string; auto?: boolean; positionSeconds?: number } = {},
  ) => {
    const csrf = document.cookie.split('; ').find((entry) => entry.startsWith('movi4u_csrf='))?.split('=')[1] || '';
    void fetch(`${API_BASE}/playback/telemetry`, {
      method: "POST",
      credentials: "include",
      keepalive: true,
      headers: {
        "Content-Type": "application/json",
        ...(csrf ? { "X-CSRF-Token": csrf } : {}),
      },
      body: JSON.stringify({
        mediaId,
        sourceId: activeRegisteredSource?.id,
        event,
        ...details,
      }),
    }).catch(() => {});
  }, [mediaId, activeRegisteredSource?.id]);

  useEffect(() => {
    if (!mediaId) return;
    sendPlaybackTelemetry("startup");
  }, [mediaId, sendPlaybackTelemetry]);

  const src = hlsSrc
    ? { src: hlsSrc, type: 'application/vnd.apple.mpegurl' }
    : directSrc
    ? { src: directSrc, type: moviSourceMimeType(directMimeType, activeRegisteredSource) }
    : null;
  const nativePlayableMimeType = ['video/mp4', 'video/webm', 'video/quicktime'].includes(src?.type || '');
  const streamingSources = registeredSources.filter((source) => source.supportsStreaming === true);
  const qualityGroups = groupSourcesByQuality(streamingSources);
  const activeQualityKey = activeRegisteredSource ? sourceQuality(activeRegisteredSource).key : '';

  useEffect(() => {
    if (p2pActive || !src) {
      setLockControlTarget(null);
      return;
    }

    const root = playerRef.current?.shadowRoot;
    if (!root) return;

    let target: HTMLDivElement | null = null;
    const style = document.createElement('style');
    style.textContent = `
      .movi-player-lock-slot {
        display: flex;
        align-items: center;
      }
      .movi-player-lock-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 32px;
        height: 32px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 6px;
        background: rgba(255, 255, 255, 0.06);
        color: #fff;
        cursor: pointer;
        transition: background-color 140ms ease, border-color 140ms ease;
      }
      .movi-player-lock-btn:hover {
        border-color: rgba(255, 255, 255, 0.32);
        background: rgba(255, 255, 255, 0.14);
      }
      .movi-player-lock-btn:focus-visible {
        outline: 2px solid var(--mov-accent-ink);
        outline-offset: 2px;
      }
      :host([data-controls-locked]) .movi-controls-bar {
        opacity: 1 !important;
        visibility: visible !important;
        pointer-events: auto !important;
      }
      :host([data-controls-locked]) .movi-controls-left,
      :host([data-controls-locked]) .movi-controls-center,
      :host([data-controls-locked]) .movi-controls-right > *:not(.movi-player-lock-slot) {
        display: none !important;
        pointer-events: none !important;
      }
      :host([data-controls-locked]) .movi-center-play-pause,
      :host([data-controls-locked]) .movi-poster-overlay,
      :host([data-controls-locked]) .movi-progress-container,
      :host([data-controls-locked]) .movi-controls-bar {
        pointer-events: none !important;
      }
      :host([data-controls-locked]) .movi-player-lock-slot,
      :host([data-controls-locked]) .movi-player-lock-btn {
        pointer-events: auto !important;
      }
    `;
    root.append(style);

    const installLockControl = () => {
      const controls = root.querySelector<HTMLElement>('.movi-controls-right');
      if (!controls) return false;
      target = document.createElement('div');
      target.className = 'movi-player-lock-slot';
      controls.append(target);
      setLockControlTarget(target);
      return true;
    };

    if (installLockControl()) {
      return () => {
        if (target) {
          setLockControlTarget((current) => current === target ? null : current);
          target.remove();
        }
        style.remove();
      };
    }

    const observer = new MutationObserver(() => {
      if (installLockControl()) observer.disconnect();
    });
    observer.observe(root, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      if (target) {
        setLockControlTarget((current) => current === target ? null : current);
        target.remove();
      }
      style.remove();
    };
  }, [Boolean(src), p2pActive]);

  useEffect(() => {
    const player = playerRef.current;
    if (!player || qualityRenditions.length < 2) return;
    const onWaiting = () => {
      sendPlaybackTelemetry("waiting", { positionSeconds: player.currentTime });
    };
    const onPlaying = () => {
      sendPlaybackTelemetry("playing", { positionSeconds: player.currentTime });
    };
    const onQualityChange = (event: Event) => {
      const detail = (event as CustomEvent<{ auto?: boolean; height?: number; label?: string; src?: string }>).detail;
      const rendition = detail?.src
        ? qualityRenditions.find((item) => item.src === detail.src)
        : detail?.label
        ? qualityRenditions.find((item) =>
          registeredSourceRenditionLabel(item.source, runtimeMinutes) === detail.label
        )
        : qualityRenditions.filter((item) => item.height === detail?.height).length === 1
        ? qualityRenditions.find((item) => item.height === detail?.height)
        : undefined;
      sendPlaybackTelemetry("qualitychange", {
        quality: detail?.label || (detail?.height ? `${detail.height}p` : undefined),
        auto: detail?.auto,
        positionSeconds: player.currentTime,
      });
      if (rendition) onRegisteredRenditionActive(rendition);
    };
    player.addEventListener('waiting', onWaiting);
    player.addEventListener('playing', onPlaying);
    player.addEventListener('qualitychange', onQualityChange);
    return () => {
      player.removeEventListener('waiting', onWaiting);
      player.removeEventListener('playing', onPlaying);
      player.removeEventListener('qualitychange', onQualityChange);
    };
  }, [onRegisteredRenditionActive, qualityRenditions, runtimeMinutes, sendPlaybackTelemetry]);

  useEffect(() => {
    const player = playerRef.current;
    if (!player || qualityRenditions.length < 2) return;
    const root = player.shadowRoot;
    if (!root) return;

    let style: HTMLStyleElement | null = null;
    let qualityEl: HTMLElement | null = null;
    let originalParent: HTMLElement | null = null;
    let originalNextSibling: ChildNode | null = null;

    const mountQualityControl = () => {
      const quality = root.querySelector<HTMLElement>(".movi-quality-container");
      const audio = root.querySelector(".movi-audio-track-container");
      if (!quality || !audio?.parentElement) return false;

      // Reuse Movi's native quality menu while restoring its button to the toolbar.
      originalParent = quality.parentElement;
      if (!originalParent) return false;
      originalNextSibling = quality.nextSibling;
      qualityEl = quality;
      audio.after(quality);

      style = document.createElement("style");
      style.textContent = `
        :host([controlslist~="noquality"]) .movi-controls-right .movi-quality-container {
          display: flex !important;
          position: static !important;
          width: auto !important;
          height: auto !important;
          margin: 0 !important;
          gap: 0 !important;
          visibility: visible !important;
          pointer-events: auto !important;
        }
        .movi-settings-btn-badge {
          display: none !important;
        }
      `;
      root.append(style);
      return true;
    };

    let observer: MutationObserver | null = null;
    if (!mountQualityControl()) {
      observer = new MutationObserver(() => {
        if (mountQualityControl()) {
          observer?.disconnect();
          observer = null;
        }
      });
      observer.observe(root, { childList: true, subtree: true });
    }

    return () => {
      observer?.disconnect();
      style?.remove();
      if (qualityEl && originalParent && qualityEl.parentElement !== originalParent) {
        originalParent.insertBefore(
          qualityEl,
          originalNextSibling?.parentNode === originalParent ? originalNextSibling : null,
        );
      }
    };
  }, [qualityRenditions.length]);

  useEffect(() => {
    if (failedSourceQualityRef.current !== activeQualityKey) {
      failedSourceIdsRef.current.clear();
      failedSourceQualityRef.current = activeQualityKey;
      sourceFallbackInProgressRef.current = false;
    }
  }, [activeQualityKey]);

  useEffect(() => {
    const player = playerRef.current;
    if (!player) return;
    const root = player.shadowRoot;
    if (!root) return;

    const languageNames: Record<string, string> = {
      BEN: "Bengali",
      CHI: "Chinese",
      ENG: "English",
      GUJ: "Gujarati",
      HIN: "Hindi",
      KAN: "Kannada",
      KOR: "Korean",
      MAL: "Malayalam",
      MAR: "Marathi",
      PUN: "Punjabi",
      TAM: "Tamil",
      TEL: "Telugu",
    };

    const normalizeMenus = () => {
      const resumeStartButton = root.querySelector<HTMLElement>(".movi-resume-no");
      if (resumeStartButton && resumeStartButton.textContent !== "From start") {
        resumeStartButton.textContent = "From start";
      }

      root.querySelectorAll<HTMLElement>(".movi-audio-track-item[data-track-id]").forEach((item) => {
        const label = item.querySelector<HTMLElement>(".movi-audio-track-label");
        const info = item.querySelector<HTMLElement>(".movi-audio-track-info");
        if (!label) return;
        const combined = `${label.textContent || ""} ${info?.textContent || ""}`.toUpperCase();
        const code = Object.keys(languageNames).find((candidate) =>
          new RegExp(`(?:^|[^A-Z])${candidate}(?:[^A-Z]|$)`).test(combined),
        );
        if (!code) return;
        if (label.textContent !== languageNames[code]) label.textContent = languageNames[code];
        if (info) {
          const cleaned = (info.textContent || "")
            .replace(new RegExp(`\\b${code}\\b`, "i"), "")
            .replace(/[•|]/g, "")
            .replace(/\s+/g, " ")
            .trim();
          if (info.textContent !== cleaned) info.textContent = cleaned;
          info.style.display = cleaned ? "" : "none";
        }
      });

      root.querySelectorAll<HTMLElement>(".movi-subtitle-track-item[data-track-id]").forEach((item) => {
        if (item.dataset.trackId === "null") return;
        const label = item.querySelector<HTMLElement>(".movi-subtitle-track-label");
        const info = item.querySelector<HTMLElement>(".movi-subtitle-track-info");
        if (!label) return;
        const combined = `${label.textContent || ""} ${info?.textContent || ""}`.toUpperCase();
        const code = Object.keys(languageNames).find((candidate) =>
          new RegExp(`(?:^|[^A-Z])${candidate}(?:[^A-Z]|$)`).test(combined),
        );
        if (!code) return;
        if (label.textContent !== languageNames[code]) label.textContent = languageNames[code];
        if (info) {
          const cleaned = (info.textContent || "")
            .replace(new RegExp(`\\b${code}\\b`, "i"), "")
            .replace(/[•|]/g, "")
            .replace(/\s+/g, " ")
            .trim();
          const nextInfo = cleaned || code;
          if (info.textContent !== nextInfo) info.textContent = nextInfo;
        }
      });

      root.querySelectorAll<HTMLElement>(".movi-subtitle-track-item[data-subtitle-lang]").forEach((item) => {
        const code = (item.dataset.subtitleLang || "").toUpperCase();
        const languageName = languageNames[code];
        if (!languageName) return;
        const label = item.querySelector<HTMLElement>(".movi-subtitle-track-label");
        const info = item.querySelector<HTMLElement>(".movi-subtitle-track-info");
        if (label && label.textContent !== languageName) label.textContent = languageName;
        if (info && info.textContent !== code) info.textContent = code;
      });
    };

    normalizeMenus();
    const observer = new MutationObserver(normalizeMenus);
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [src, hlsSrc, directSrc]);

  useEffect(() => {
    softwareAttemptedSourceIdRef.current = null;
  }, [activeRegisteredSource?.id]);

  useEffect(() => {
    relayFallbackAttemptedSourceIdsRef.current.clear();
    expiredLinkRefreshAttemptedRef.current.clear();
    failedPlaybackSourceIdsRef.current.clear();
  }, [mediaId, currentSeason, currentEpisode]);

  const handleSourcePlaybackError = useCallback(() => {
    if (sourceFallbackInProgressRef.current || !activeRegisteredSource) {
      if (!activeRegisteredSource) setPlaybackError(true);
      return;
    }

    const qualityKey = sourceQuality(activeRegisteredSource).key;
    if (failedSourceQualityRef.current !== qualityKey) {
      failedSourceIdsRef.current.clear();
      failedSourceQualityRef.current = qualityKey;
    }

    const tryAlternateSource = () => {
      failedSourceIdsRef.current.add(activeRegisteredSource.id);
      failedPlaybackSourceIdsRef.current.add(activeRegisteredSource.id);
      const getPreferredSource = (sources: RegisteredSourceOption[]) => {
        const sameProviderSources = sources.filter(
          (source) => source.provider === activeRegisteredSource.provider,
        );
        return pickRandomSource(sameProviderSources.length ? sameProviderSources : sources);
      };
      const activeGroup = qualityGroups.find((group) => group.key === qualityKey);
      const availableInGroup = (group: (typeof qualityGroups)[number]) => group.sources.filter((source) =>
        !failedSourceIdsRef.current.has(source.id) &&
        !failedPlaybackSourceIdsRef.current.has(source.id)
      );
      let fallback = activeGroup ? getPreferredSource(availableInGroup(activeGroup)) : null;
      if (!fallback) {
        const activeHeight = registeredSourceHeight(activeRegisteredSource);
        const alternateGroups = qualityGroups
          .filter((group) => group.key !== qualityKey)
          .sort((left, right) => {
            const leftHeight = Math.max(...left.sources.map(registeredSourceHeight));
            const rightHeight = Math.max(...right.sources.map(registeredSourceHeight));
            return Math.abs(leftHeight - activeHeight) - Math.abs(rightHeight - activeHeight) ||
              leftHeight - rightHeight;
          });
        for (const group of alternateGroups) {
          fallback = getPreferredSource(availableInGroup(group));
          if (fallback) break;
        }
      }
      if (!fallback) {
        setPlaybackError(true);
        return;
      }

      sourceFallbackInProgressRef.current = true;
      expiredLinkRefreshAttemptedRef.current.add(fallback.id);
      failedPlaybackSourceIdsRef.current.add(fallback.id);
      void Promise.resolve(onRegisteredSourceSelect(fallback))
        .then((selected) => {
          sourceFallbackInProgressRef.current = false;
          if (selected === false) tryAlternateSource();
        })
        .catch(() => {
          sourceFallbackInProgressRef.current = false;
          tryAlternateSource();
        });
    };

    if (
      !expiredLinkRefreshAttemptedRef.current.has(activeRegisteredSource.id) &&
      softwareAttemptedSourceIdRef.current !== activeRegisteredSource.id
    ) {
      expiredLinkRefreshAttemptedRef.current.add(activeRegisteredSource.id);
      sourceFallbackInProgressRef.current = true;
      void Promise.resolve(onRegisteredSourceSelect(activeRegisteredSource))
        .then((selected) => {
          sourceFallbackInProgressRef.current = false;
          if (selected === false) tryAlternateSource();
          else if (selected === true) setPlaybackError(false);
        })
        .catch(() => {
          sourceFallbackInProgressRef.current = false;
          tryAlternateSource();
        });
      return;
    }

    tryAlternateSource();
  }, [activeRegisteredSource, onRegisteredSourceSelect, qualityGroups]);

  const handlePlayerErrorDisplay = useCallback((info: {
    canRetry: boolean;
    canTrySoftware: boolean;
    message: string | null;
    title: string | null;
  }) => {
    setPlayerErrorDisplay({
      title: info.title || "Playback error",
      message: info.message || "The link is no longer valid.",
      canRetry: info.canRetry,
    });
    const activeSourceId = activeRegisteredSource?.id || "";
    if (
      info.canTrySoftware &&
      playerRef.current &&
      softwareAttemptedSourceIdRef.current !== activeSourceId
    ) {
      softwareAttemptedSourceIdRef.current = activeSourceId;
      void playerRef.current.enableSoftwareDecoding().catch(() => setPlaybackError(true));
      return;
    }

    const activeRelayFallback = qualityRenditions.find((rendition) =>
      rendition.source.id === activeSourceId &&
      rendition.fallbackSrc &&
      !relayFallbackAttemptedSourceIdsRef.current.has(rendition.source.id)
    );
    if (activeRelayFallback?.fallbackSrc) {
      relayFallbackAttemptedSourceIdsRef.current.add(activeRelayFallback.source.id);
      onRegisteredSourceRelayFallback(
        [activeRelayFallback.source.id],
        activeRelayFallback.fallbackSrc,
      );
      setPlaybackError(false);
      console.warn('Direct playback failed; retrying the selected source through the API stream relay.');
      return;
    }

    if (
      activeRegisteredSource &&
      !expiredLinkRefreshAttemptedRef.current.has(activeRegisteredSource.id) &&
      softwareAttemptedSourceIdRef.current !== activeRegisteredSource.id
    ) {
      handleSourcePlaybackError();
      return;
    }

    handleSourcePlaybackError();
  }, [
    activeRegisteredSource?.id,
    handleSourcePlaybackError,
    onRegisteredSourceRelayFallback,
    qualityRenditions,
  ]);

  const reportPlaybackProgress = useCallback((completed = false) => {
    const player = p2pActive ? p2pVideoRef.current : playerRef.current;
    if (!player) return;
    const duration = player.duration;
    if (!Number.isFinite(duration) || duration <= 0) return;
    const position = completed ? duration : player.currentTime;
    if (!Number.isFinite(position)) return;
    if (position > 0 || lastPlaybackPositionRef.current !== null) {
      lastPlaybackPositionRef.current = position;
    }
    if (!completed && Math.abs(position - lastSavedPositionRef.current) < 5 && position < duration - 2) return;
    lastSavedPositionRef.current = position;
    onPlaybackUpdate(position, duration);
  }, [p2pActive, p2pVideoRef, onPlaybackUpdate]);

  useEffect(() => {
    lastSavedPositionRef.current = 0;
    const player = p2pActive ? p2pVideoRef.current : playerRef.current;
    if (!player) return;
    resumePendingRef.current = true;
    const onTimeUpdate = () => {
      if (!resumePendingRef.current) reportPlaybackProgress();
    };
    const onEnded = () => reportPlaybackProgress(true);
    const resume = () => {
      const position = lastPlaybackPositionRef.current ?? initialPosition;
      if (position > 5 && Number.isFinite(position)) {
        if (player.currentTime === 0 && player.duration > position) {
          player.currentTime = position;
        }
        lastSavedPositionRef.current = position;
        if (lastPlaybackPositionRef.current === null) {
          lastPlaybackPositionRef.current = position;
        }
      } else if (lastPlaybackPositionRef.current === null) {
        lastPlaybackPositionRef.current = position;
        lastSavedPositionRef.current = position;
      }
      resumePendingRef.current = false;
    };
    player.addEventListener('timeupdate', onTimeUpdate);
    player.addEventListener('ended', onEnded);
    if (player.readyState >= 1) resume();
    else player.addEventListener('loadedmetadata', resume, { once: true });
    return () => {
      player.removeEventListener('timeupdate', onTimeUpdate);
      player.removeEventListener('ended', onEnded);
      player.removeEventListener('loadedmetadata', resume);
    };
  }, [p2pActive, p2pVideoRef, directSrc, hlsSrc, initialPosition, reportPlaybackProgress]);

  useEffect(() => {
    if (!autoFullscreen) return;
    onAutoFsDone?.();
    const timeout = setTimeout(() => {
      void shellRef.current?.requestFullscreen?.().catch(() => {});
    }, 300);
    return () => clearTimeout(timeout);
  }, [autoFullscreen, onAutoFsDone, p2pActive, directSrc, hlsSrc]);

  useEffect(() => {
    const player = playerRef.current;
    const textTracks = player?.textTracks;
    if (!textTracks) return;
    for (let index = 0; index < textTracks.length; index += 1) {
      const track = textTracks[index];
      track.mode = selectedSubtitle !== "off" &&
        subtitleTracks[index]?.id === selectedSubtitle
        ? "showing"
        : "disabled";
    }
  }, [selectedSubtitle, subtitleTracks, directSrc, hlsSrc]);

  const languagesLabel = [...new Set(
    registeredSources.map((source) => source.language).filter((language): language is string => Boolean(language))
  )].join(', ');
  const subline = [
    year,
    languagesLabel,
    isTV ? `S${String(currentSeason).padStart(2, '0')} · E${String(currentEpisode).padStart(2, '0')}` : '',
  ].filter(Boolean).join(' · ');

  if (!src && !p2pActive && !canP2P) return null;

  return (
    <div
      ref={shellRef}
      className={`cine-player-shell${controlsLocked ? ' is-locked' : ''}`}
      tabIndex={0}
      onPointerMove={revealControls}
      onPointerDown={revealControls}
      onPointerDownCapture={(event) => {
        if (!controlsLocked) return;
        const unlockTarget = event.nativeEvent.composedPath().some((node) =>
          node instanceof Element &&
          Boolean(node.closest('.movi-player-lock-btn, .watch-player-lock-btn')),
        );
        if (!unlockTarget) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      {p2pActive ? (
        <video
          ref={p2pVideoRef}
          className="cine-media-player cine-p2p-player"
          controls={!controlsLocked}
          autoPlay
          playsInline
          onError={() => {
            if (onP2P) onP2P();
            else setPlaybackError(true);
          }}
        />
      ) : src ? (
        <MoviPlayer
          ref={playerRef}
          className="cine-media-player"
          wasmurl={moviWasmUrl}
          engine={hlsSrc ? 'shaka hlsjs native wasm' : nativePlayableMimeType ? 'native wasm' : undefined}
          buffersize={250}
          poster={backdrop ? posterUrl(backdrop, 'w1280') : poster ? posterUrl(poster, 'w780') : undefined}
          controls
          thumb
          data-controls-locked={controlsLocked ? 'true' : undefined}
          autoplay
          backgroundplay
          playsinline
          objectfit="contain"
          controlslist="noquality"
          title={title}
          onErrorDisplay={handlePlayerErrorDisplay}
        >
          <div slot="error" className="cine-host-error-screen" role="alert">
            <strong>{playerErrorDisplay.title}</strong>
            <span>{playerErrorDisplay.message}</span>
            {playerErrorDisplay.canRetry ? (
              <div className="watch-stage-state-actions">
                <button
                  type="button"
                  className="m4u-btn-primary is-compact"
                  onClick={() => void onRetry()}
                >
                  Retry
                </button>
              </div>
            ) : null}
          </div>
          {qualityRenditions.length > 1 ? qualityRenditions.map((rendition) => (
            <source
              key={`${rendition.source.id}:${rendition.src}`}
              src={rendition.src}
              type={moviSourceMimeType(rendition.mimeType, rendition.source)}
              data-height={rendition.height}
              data-bandwidth={estimatedSourceBandwidth(
                rendition.source,
                rendition.height,
                runtimeMinutes,
              )}
              data-label={registeredSourceRenditionLabel(rendition.source, runtimeMinutes)}
              data-codec={registeredSourceCodec(rendition.source)?.codec}
              data-default={rendition.source.id === activeRegisteredSource?.id ? '' : undefined}
            />
          )) : <source key={src?.src || 'empty'} src={src?.src} type={src?.type} />}
          {subtitleTracks.map((track) => (
            <track
              key={track.id}
              kind="subtitles"
              src={`${API_BASE}/media/${encodeURIComponent(mediaId || "")}/subtitles/${encodeURIComponent(track.id)}/content?token=${encodeURIComponent(playbackToken || "")}`}
              srcLang={track.language}
              label={track.label}
              default={track.default === true}
            />
          ))}
        </MoviPlayer>
      ) : canP2P ? (
        <div className="watch-torrent-placeholder" role="status">
          <strong>Browser torrent available</strong>
          <span>Start the stream with the button above</span>
        </div>
      ) : null}

      {lockControlTarget && createPortal(
        <button
          type="button"
          className="movi-player-lock-btn"
          aria-label={controlsLocked ? 'Unlock player controls' : 'Lock player controls'}
          title={controlsLocked ? 'Unlock controls' : 'Lock controls'}
          onClick={(event) => {
            event.stopPropagation();
            setControlsLocked((value) => !value);
          }}
          onKeyDown={(event) => {
            if (event.key !== ' ' && event.key !== 'Enter') return;
            event.preventDefault();
            event.stopPropagation();
            setControlsLocked((value) => !value);
          }}
        >
          {controlsLocked ? <Unlock size={15} /> : <Lock size={15} />}
        </button>,
        lockControlTarget,
      )}
      {p2pActive && (
        <button
          type="button"
          className={`watch-player-lock-btn${controlsVisible || controlsLocked ? ' is-visible' : ''}`}
          onClick={() => setControlsLocked((value) => !value)}
          aria-label={controlsLocked ? 'Unlock player controls' : 'Lock player controls'}
          title={controlsLocked ? 'Unlock controls' : 'Lock controls'}
        >
          {controlsLocked ? <Unlock size={15} /> : <Lock size={15} />}
        </button>
      )}

      {playbackError && (
        <div className="cine-playback-error" role="alert">
          <strong>This source could not be played.</strong>
          <span>Try again or download it and open it in a compatible video player.</span>
          <div className="watch-stage-state-actions">
            {directSrc && <a className="m4u-btn-secondary is-compact" href={directSrc} download>Download video</a>}
            <button
              type="button"
              className="m4u-btn-primary is-compact"
              onClick={() => {
                failedSourceIdsRef.current.clear();
                failedPlaybackSourceIdsRef.current.clear();
                sourceFallbackInProgressRef.current = false;
                relayFallbackAttemptedSourceIdsRef.current.clear();
                setPlaybackError(false);
                onRetry();
              }}
            >
              Retry playback
            </button>
          </div>
        </div>
      )}
      {p2pMessage && (
        <div className="watch-p2p-message" role="status">
          {p2pMessage}
        </div>
      )}

      {/* Top overlay inside player */}
      <div className={`watch-player-topbar${controlsVisible && !controlsLocked ? ' is-visible' : ''}`}>
        <a href={import.meta.env.BASE_URL} className="watch-player-icon-btn" aria-label="Back to catalog">
          <ArrowLeft size={16} />
        </a>

        <div className="watch-player-title-group">
          <div className="watch-player-title">{title}</div>
          {subline ? <div className="watch-player-sub">{subline}</div> : null}
        </div>

        <div className="watch-player-top-actions">
          {subtitleTracks.length > 0 && (
            <select
              className="cine-source-select"
              aria-label="Subtitle track"
              value={selectedSubtitle}
              onChange={(event) => setSelectedSubtitle(event.target.value)}
            >
              <option value="off">Subtitles off</option>
              {subtitleTracks.map((track) => (
                <option key={track.id} value={track.id}>{track.label}</option>
              ))}
            </select>
          )}

          {isTV && hasNextEpisode && onNextEpisode && (
            <button type="button" onClick={onNextEpisode} className="watch-player-pill-btn is-accent" title="Next Episode">
              Next Ep
            </button>
          )}

          {isTV && onOpenEpisodes && (
            <button type="button" onClick={onOpenEpisodes} className="watch-player-pill-btn" title="Episodes">
              Episodes
            </button>
          )}

          {canP2P && onP2P && (
            <button
              type="button"
              onClick={onP2P}
              title={p2pActive ? "Stop browser torrent" : "Stream directly from peers; your IP is visible and your browser may upload pieces"}
              aria-label={p2pActive ? "Stop browser torrent" : "Stream torrent in browser"}
              className={`watch-player-pill-btn${p2pActive ? ' is-accent' : ''}`}
            >
              <Zap size={15} aria-hidden="true" />
              {p2pActive ? "Stop torrent" : "Stream torrent"}
            </button>
          )}

          <button type="button" className="watch-player-icon-btn" onClick={handleShare} aria-label="Share title" title="Copy link">
            {copied ? <Check size={15} /> : <Share2 size={15} />}
          </button>
          <TheaterModeButton theaterMode={theaterMode} onToggle={onToggleTheaterMode} />
        </div>
      </div>

      {p2pActive && qualities.length > 1 && (
        <div className="watch-p2p-qualities">
          {qualities.map(q => (
            <button
              key={q.id}
              type="button"
              onClick={() => onQuality(q.id)}
              className={`watch-player-pill-btn${activeQ === q.id ? ' is-accent' : ''}`}
            >
              {q.label}
            </button>
          ))}
        </div>
      )}
      {p2pActive && p2pProgress < 5 && (
        <div style={{
          position: 'absolute', inset: 0, zIndex: 30, pointerEvents: 'none',
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 14,
          background: 'rgba(0,0,0,0.6)',
        }}>
          <Spinner size={48} />
          <div style={{ textAlign: 'center' }}>
            <div style={{ color: '#fff', fontWeight: 700, fontSize: 15 }}>Connecting to peers…</div>
            <div style={{ color: '#999', fontSize: 12, marginTop: 4 }}>{p2pProgress}% · {p2pSpeed} KB/s</div>
          </div>
        </div>
      )}

      {showEpisodePanel && (
        <EpisodePanel
          tmdbId={tmdbId}
          currentSeason={currentSeason}
          currentEpisode={currentEpisode}
          onSelect={onSelectEpisode}
          onClose={onCloseEpisodePanel}
        />
      )}
    </div>
  );
}

// ── App ────────────────────────────────────────────────────────────────────────

type AppMode = 'loading' | 'playing' | 'error';
type PlayerMode = 'iframe' | 'movi';
type PlaybackSourceMode = 'auto' | 'torrent' | 'quality' | 'speed';

export default function App() {
  const p = new URLSearchParams(window.location.search);
  const sourceId = p.get('source') || '';
  const type = p.get('type') || 'movie';
  const tmdbId = p.get('id') || p.get('tmdb') || '';
  const mediaId = p.get('mediaId') || '';
  const title = p.get('title') || '';
  const poster = p.get('poster') || '';
  const overview = p.get('overview') || '';
  const year = p.get('year') || '';
  const imdbId = p.get('imdb') || '';
  const initSeason = parseInt(p.get('season') || '1', 10);
  const initEpisode = parseInt(p.get('episode') || '1', 10);
  const initPosition = Number.parseFloat(p.get('pos') || '0');

  const isTV = type === 'tv' || type === 'anime';
  const hasMedia = Boolean(sourceId || title || tmdbId || imdbId);

  const videoRef = useRef<HTMLVideoElement>(null);
  const wtRef = useRef<any>(null);
  const [libraryItem, setLibraryItem] = useState<LibraryEntry>(() => createLibraryEntry({
    type,
    title: title || 'Untitled',
    poster,
    overview,
    year,
    tmdbId,
    imdbId,
    season: initSeason,
    episode: initEpisode,
  }));
  const [resumePosition] = useState(() => {
    const savedEntry = getLibraryEntries().find((entry) => entry.key === libraryItem.key);
    const explicitPosition = Number.isFinite(initPosition) && initPosition > 5 ? initPosition : 0;
    if (explicitPosition > 0) return explicitPosition;
    const savedPosition = savedEntry?.position || 0;
    const savedDuration = savedEntry?.duration || 0;
    return savedPosition > 5 && savedDuration > 0 && savedPosition < savedDuration * 0.95
      ? savedPosition
      : 0;
  });
  const [libraryError, setLibraryError] = useState('');
  const [detailMeta, setDetailMeta] = useState<WatchDetailMeta | null>(null);

  useEffect(() => {
    if (!hasMedia || !/^\d+$/.test(tmdbId)) {
      setDetailMeta(null);
      return;
    }
    const controller = new AbortController();
    const detailEndpoint = isTV
      ? `${API_BASE}/tv-detail/${encodeURIComponent(tmdbId)}`
      : `${API_BASE}/movie-detail/${encodeURIComponent(tmdbId)}`;
    Promise.all([
      fetch(detailEndpoint, { signal: controller.signal }).then((response) => (response.ok ? response.json() : null)).catch(() => null),
      fetch(`${API_BASE}/watchmode-release-dates?tmdbId=${encodeURIComponent(tmdbId)}&type=${isTV ? "tv" : "movie"}`, { signal: controller.signal })
        .then((response) => (response.ok ? response.json() : null))
        .catch(() => null),
    ])
      .then(([detail, watchmode]) => {
        if (detail) setDetailMeta({
          ...detail,
          theatricalDate: watchmode?.theatricalDate ?? null,
          theaterPrintAssessment: watchmode?.theaterPrintAssessment,
          ottReleases: Array.isArray(watchmode?.releases) ? watchmode.releases : [],
        });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [hasMedia, isTV, tmdbId]);

  useEffect(() => {
    if (!hasMedia || !title) return;
    try {
      const updated = recordLibraryPlayback(createLibraryEntry({
        type,
        title,
        poster: detailMeta?.posterPath || poster,
        overview: detailMeta?.overview || overview,
        year,
        tmdbId,
        imdbId,
        season: initSeason,
        episode: initEpisode,
      }));
      setLibraryItem(updated);
      setLibraryError('');
    } catch (error) {
      console.error('Could not save playback to the Movi4u library.', error);
      setLibraryError('Could not save your library on this device.');
    }
  }, [hasMedia, type, title, poster, overview, year, tmdbId, imdbId, initSeason, initEpisode, detailMeta?.posterPath, detailMeta?.overview]);

  const toggleLibraryValue = useCallback((field: 'liked' | 'watchlisted') => {
    try {
      const updated = updateLibraryEntry({
        ...libraryItem,
        [field]: !libraryItem[field],
      });
      setLibraryItem(updated);
      setLibraryError('');
      if (field === 'watchlisted') {
        const targetId = tmdbId || imdbId || libraryItem.key;
        const csrf = document.cookie.split('; ').find((entry) => entry.startsWith('movi4u_csrf='))?.split('=')[1] || '';
        void fetch(`${API_BASE}/watchlist${updated.watchlisted ? '' : `/${encodeURIComponent(targetId)}`}`, {
          method: updated.watchlisted ? 'POST' : 'DELETE',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
          },
          body: updated.watchlisted ? JSON.stringify({ mediaId: targetId, mediaType: isTV ? 'tv' : 'movie' }) : undefined,
        }).then((response) => {
          if (!response.ok) setLibraryError('Watchlist could not be saved to your account.');
        }).catch(() => setLibraryError('Watchlist could not be saved to your account.'));
      }
    } catch (error) {
      console.error('Could not update the Movi4u library.', error);
      setLibraryError('Could not save your library on this device.');
    }
  }, [libraryItem, tmdbId, imdbId, isTV]);

  const updatePlayback = useCallback((position: number, duration: number) => {
    try {
      updateLibraryPlayback(libraryItem.key, position, duration);
      setLibraryItem((current) => ({
        ...current,
        position: position / duration >= 0.95 ? 0 : position,
        duration: position / duration >= 0.95 ? 0 : duration,
        lastPlayedAt: Date.now(),
      }));
      const targetId = tmdbId || libraryItem.key;
      const csrf = document.cookie.split('; ').find((entry) => entry.startsWith('movi4u_csrf='))?.split('=')[1] || '';
      void fetch(`${API_BASE}/playback/history`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
        },
        body: JSON.stringify({
          mediaId: targetId,
          episodeId: isTV ? `${initSeason}:${initEpisode}` : '',
          playbackPosition: position,
          duration,
          completed: position / duration >= 0.95,
          seriesId: isTV ? tmdbId : undefined,
          seasonNumber: isTV ? initSeason : undefined,
          episodeNumber: isTV ? initEpisode : undefined,
        }),
      }).catch(() => {});
    } catch (error) {
      console.warn('Could not save playback position.', error);
    }
  }, [libraryItem.key, tmdbId, isTV, initSeason, initEpisode]);

  const openLibrary = useCallback(() => window.location.assign(`${import.meta.env.BASE_URL}?library=1`), []);

  const [appMode, setAppMode] = useState<AppMode>('loading');
  const [playerMode, setPlayerMode] = useState<PlayerMode>('iframe');
  const [playbackSourceMode, setPlaybackSourceMode] = useState<PlaybackSourceMode>('auto');
  const [playbackSourceMessage, setPlaybackSourceMessage] = useState('');
  const [autoTorrentPending, setAutoTorrentPending] = useState(false);
  const [theaterMode, setTheaterMode] = useState(false);
  const [iframeSrc, setIframeSrc] = useState('');
  const [iframeServer, setIframeServer] = useState('default');
  const [hlsSrc, setHlsSrc] = useState('');
  const [directSrc, setDirectSrc] = useState('');
  const [registeredSources, setRegisteredSources] = useState<RegisteredSourceOption[]>([]);
  const [activeRegisteredSource, setActiveRegisteredSource] = useState<RegisteredSourceOption | null>(null);
  const [isOwner, setIsOwner] = useState(false);
  const [qualityRenditions, setQualityRenditions] = useState<RegisteredQualityRendition[]>([]);
  const [resolvedMediaId, setResolvedMediaId] = useState<string>(mediaId);
  const [playbackToken, setPlaybackToken] = useState<string>('');
  const [directMimeType, setDirectMimeType] = useState<string>('video/mp4');
  const [autoFs, setAutoFs] = useState(false);

  useEffect(() => {
    let active = true;
    const refreshOwner = () => {
      fetch('/api/auth/me', { credentials: 'include' })
        .then((response) => response.ok ? response.json() : null)
        .then((data) => {
          if (active) setIsOwner(data?.user?.role === 'owner');
        })
        .catch(() => {
          if (active) setIsOwner(false);
        });
    };
    refreshOwner();
    const interval = window.setInterval(refreshOwner, 5 * 60 * 1000);
    const onFocus = () => refreshOwner();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refreshOwner();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);
  const vidlinkUrlRef = useRef<string>('');
  const playbackLoadIdRef = useRef(0);
  const sourceSelectionIdRef = useRef(0);
  const p2pLoadIdRef = useRef(0);
  const p2pProgressIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const p2pMessageTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [canP2P, setCanP2P] = useState(false);
  const [p2pActive, setP2pActive] = useState(false);
  const [p2pMessage, setP2pMessage] = useState('');
  const [p2pProg, setP2pProg] = useState(0);
  const [p2pSpeed, setP2pSpeed] = useState(0);
  const [qualities, setQualities] = useState<BrowserTorrentSource[]>([]);
  const [activeQ, setActiveQ] = useState('');

  const [currentSeason, setCurrentSeason] = useState(initSeason);
  const [currentEpisode, setCurrentEpisode] = useState(initEpisode);
  const [totalEpisodes, setTotalEpisodes] = useState<number>(0);
  const [totalSeasons, setTotalSeasons] = useState<number>(0);
  const [showEpisodePanel, setShowEpisodePanel] = useState(false);

  const destroyP2PClient = useCallback(() => {
    p2pLoadIdRef.current += 1;
    if (p2pProgressIntervalRef.current) {
      clearInterval(p2pProgressIntervalRef.current);
      p2pProgressIntervalRef.current = null;
    }
    if (p2pMessageTimeoutRef.current) {
      clearTimeout(p2pMessageTimeoutRef.current);
      p2pMessageTimeoutRef.current = null;
    }
    const client = wtRef.current;
    wtRef.current = null;
    if (client) {
      try {
        client.destroy();
      } catch (error) {
        console.error('[peer-to-peer] Could not stop the client.', error);
      }
    }
  }, []);

  useEffect(() => () => destroyP2PClient(), [destroyP2PClient]);

  useEffect(() => {
    if (!isTV || !tmdbId) return;
    let active = true;
    fetchSeriesInfo(tmdbId).then(seasons => {
      if (!active) return;
      setTotalSeasons(seasons.length);
      const cur = seasons.find(s => s.season_number === currentSeason);
      setTotalEpisodes(cur?.episode_count ?? 0);
    });
    return () => { active = false; };
  }, [isTV, tmdbId, currentSeason]);

  const buildIframeSrc = useCallback((season: number, episode: number, server?: string): string | null => {
    if (!imdbId && !tmdbId) return null;
    // Supported embed servers from 67movies.homes/server.js configuration
    const tid = tmdbId;
    const iid = imdbId;
    switch (server) {
      case 'moviesapi':
        return isTV
          ? `https://moviesapi.to/tv/${tid}-${season}-${episode}`
          : `https://moviesapi.to/movie/${tid}`;
      case 'cinezo':
        return isTV
          ? `https://player.cinezo.live/embed/tv/${tid}/${season}/${episode}`
          : `https://player.cinezo.live/embed/movie/${tid}`;
      case 'cinesrc':
        return isTV
          ? `https://cinesrc.st/embed/tv/${tid}?s=${season}&e=${episode}`
          : `https://cinesrc.st/embed/movie/${tid}`;
      case 'peestream':
        return isTV
          ? `https://peestream.in/embed/?tmdbId=${tid}&type=show&season=${season}&episode=${episode}`
          : `https://peestream.in/embed/?tmdbId=${tid}&type=movie`;
      case 'flaxmovies':
        return isTV
          ? `https://flaxmovies.xyz/embed/tv/${tid}/${season}/${episode}`
          : `https://flaxmovies.xyz/embed/movie/${tid}`;
      case 'vidsrc':
        return isTV
          ? `https://vidsrc-embed.ru/embed/tv/${iid}-${season}-${episode}`
          : `https://vidsrc-embed.ru/embed/movie/${iid}`;
      case 'videasy':
        return isTV
          ? `https://player.videasy.net/tv/${tid}/${season}/${episode}`
          : `https://player.videasy.net/movie/${tid}`;
      default: {
        // Original gemma embed (default fallback)
        if (!iid) return null;
        const prefix = isTV ? 's' : 'f';
        let spUrl = `https://gemma416okl.com/play/${prefix}${iid}?d=allmovielandapp.app`;
        if (isTV) spUrl += `&s=${season}&e=${episode}`;
        return spUrl;
      }
    }
  }, [imdbId, tmdbId, isTV]);

  const switchToProviderEmbed = useCallback((season: number, episode: number) => {
    const src = buildIframeSrc(season, episode);
    if (!src) return;
    playbackLoadIdRef.current += 1;
    sourceSelectionIdRef.current += 1;
    destroyP2PClient();
    setP2pActive(false);
    setActiveRegisteredSource(null);
    setIframeSrc(src);
    setHlsSrc('');
    setDirectSrc('');
    setPlayerMode('iframe');
    setAppMode('playing');
  }, [buildIframeSrc, destroyP2PClient]);

  const load = useCallback(async (season: number, episode: number) => {
    const playbackLoadId = ++playbackLoadIdRef.current;
    sourceSelectionIdRef.current += 1;
    destroyP2PClient();
    setPlaybackSourceMode('auto');
    setPlaybackSourceMessage('');
    setAutoTorrentPending(false);
    setAppMode('loading');
    setIframeSrc('');
    setHlsSrc('');
    setDirectSrc('');
    setQualityRenditions([]);
    setP2pActive(false);
    setP2pMessage('');
    setCanP2P(false);
    setQualities([]);
    setActiveQ('');
    vidlinkUrlRef.current = '';
    setPlayerMode('iframe');

    if (sourceId) {
      if (sourceId.startsWith('telegram:')) {
        const telegramReference = /^telegram:channel:(-100\d+):(\d+)$/.exec(sourceId);
        if (telegramReference) {
          window.location.replace(`https://t.me/c/${telegramReference[1].slice(4)}/${telegramReference[2]}`);
          return;
        }
        setAppMode('error');
        return;
      }
      setDirectMimeType(importedVideoMimeType(sourceId));
      setDirectSrc(`${API_BASE}/imported-movies?source=${encodeURIComponent(sourceId)}`);
      setPlayerMode('movi');
      setAppMode('playing');
      return;
    }

    const registered = await resolveRegisteredSources(tmdbId, type, undefined, mediaId);
    if (playbackLoadIdRef.current !== playbackLoadId) return;
    if (!registered && tmdbId && type) {
      // No playable sources found — try on-demand fetch to get fresh sources
      try {
        const onDemandRes = await fetch(
          `/api/on-demand?tmdbId=${encodeURIComponent(tmdbId)}&type=${encodeURIComponent(type)}&title=${encodeURIComponent(title || '')}&year=${encodeURIComponent(year || '')}`,
          { signal: AbortSignal.timeout(90000) },
        );
        if (onDemandRes.ok) {
          const onDemandData = await onDemandRes.json() as { status: string };
          if (onDemandData.status === 'found' && playbackLoadIdRef.current === playbackLoadId) {
            // Sources were fetched — retry resolving
            const retried = await resolveRegisteredSources(tmdbId, type, undefined, mediaId);
            if (retried && playbackLoadIdRef.current === playbackLoadId) {
              setResolvedMediaId(retried.resolvedMediaId || mediaId);
              setPlaybackToken(retried.playbackToken || '');
              setDirectMimeType(retried.mimeType);
              setDirectSrc(retried.src);
              setRegisteredSources(retried.sources || []);
              setActiveRegisteredSource(retried.activeSource || null);
              setQualityRenditions(retried.rendition ? [retried.rendition] : []);
              const torrents = browserTorrentSources(retried.sources || []);
              setQualities(torrents);
              setActiveQ(torrents[0]?.id ?? '');
              setCanP2P(torrents.length > 0);
              setPlayerMode('movi');
              setAppMode('playing');
              return;
            }
          }
        }
      } catch { /* fall through to iframe/error */ }
      if (playbackLoadIdRef.current !== playbackLoadId) return;
    }
    if (registered) {
      setResolvedMediaId(registered.resolvedMediaId || mediaId);
      setPlaybackToken(registered.playbackToken || '');
      setDirectMimeType(registered.mimeType);
      setDirectSrc(registered.src);
      setRegisteredSources(registered.sources || []);
      setActiveRegisteredSource(registered.activeSource || null);
      setQualityRenditions(registered.rendition ? [registered.rendition] : []);
      const torrents = browserTorrentSources(registered.sources || []);
      setQualities(torrents);
      setActiveQ(torrents[0]?.id ?? '');
      setCanP2P(torrents.length > 0);
      if (registered.rendition) {
        setPlayerMode('movi');
        setAppMode('playing');
        void resolveRegisteredQualityRenditions(
          registered.resolvedMediaId,
          registered.sources,
          registered.rendition,
        ).then((renditions) => {
          if (playbackLoadIdRef.current === playbackLoadId) setQualityRenditions(renditions);
        }).catch((error) => {
          console.warn('Could not prepare automatic quality selection.', error);
        });
        return;
      }
      const providerSrc = buildIframeSrc(season, episode);
      if (providerSrc) {
        setIframeSrc(providerSrc);
        setPlayerMode('iframe');
        setAppMode('playing');
        return;
      }
      setAutoTorrentPending(torrents.length > 0);
      setPlayerMode('movi');
      setAppMode('playing');
      return;
    }

    const registeredLookup = await fetch(
      mediaId
        ? `${API_BASE}/media/${encodeURIComponent(mediaId)}/sources`
        : `${API_BASE}/media/by-tmdb/${encodeURIComponent(tmdbId)}/${encodeURIComponent(type === 'tv' ? 'tv' : 'movie')}`,
      { credentials: 'include', signal: AbortSignal.timeout(10000) },
    ).catch(() => null);
    if (playbackLoadIdRef.current !== playbackLoadId) return;
    if (registeredLookup?.ok) {
      const registeredData = await registeredLookup.json().catch(() => null);
      if (playbackLoadIdRef.current !== playbackLoadId) return;
      if (Array.isArray(registeredData?.sources) && (registeredData.media?.id || mediaId)) {
        setResolvedMediaId(String(registeredData.media?.id || mediaId));
        const sources = registeredData.sources as RegisteredSourceOption[];
        const torrents = browserTorrentSources(sources);
        const playableSource = sources.find((source) =>
          source.provider !== "torrent" && source.supportsStreaming === true
        ) || null;
        setRegisteredSources(sources);
        setActiveRegisteredSource(playableSource);
        setQualities(torrents);
        setActiveQ(torrents[0]?.id ?? '');
        setCanP2P(torrents.length > 0);
        if (torrents.length && !playableSource) {
          setPlayerMode('movi');
          setAppMode('playing');
        } else {
          setAppMode('error');
        }
        return;
      }
    }

    // No DDL sources — cascade through all embed servers then VidLink
    const embedServersToTry = ['moviesapi','cinezo','cinesrc','peestream','flaxmovies','videasy','vidsrc','default'] as const;
    let embedFound = false;
    if (tmdbId || imdbId) {
      for (const server of embedServersToTry) {
        if (playbackLoadIdRef.current !== playbackLoadId) return;
        const src = buildIframeSrc(season, episode, server);
        if (!src) continue;
        try {
          const probe = await fetch(src, { method: 'HEAD', signal: AbortSignal.timeout(4000) });
          if (probe.ok || probe.status === 405) {
            setIframeSrc(src);
            setIframeServer(server);
            setPlayerMode('iframe');
            setAppMode('playing');
            embedFound = true;
            resolveVidLink({ tmdbId, type, season: isTV ? season : undefined, episode: isTV ? episode : undefined })
              .then(url => { if (url && playbackLoadIdRef.current === playbackLoadId) vidlinkUrlRef.current = url; })
              .catch(() => {});
            break;
          }
        } catch { /* try next */ }
      }
    }
    if (embedFound) return;

    if (playbackLoadIdRef.current !== playbackLoadId) return;
    const url = await resolveVidLink({
      tmdbId, type,
      season: isTV ? season : undefined,
      episode: isTV ? episode : undefined,
    });
    if (playbackLoadIdRef.current !== playbackLoadId) return;
    if (url) {
      setHlsSrc(url);
      setPlayerMode('movi');
      setAppMode('playing');
    } else {
      setAppMode('error');
    }

    resolveRD({
      imdbId: imdbId || undefined, tmdbId: tmdbId || undefined, type,
      season: isTV ? season : undefined,
      episode: isTV ? episode : undefined,
    }).then(rd => {
      if (playbackLoadIdRef.current !== playbackLoadId) return;
      if (rd) {
        setDirectMimeType('video/mp4');
        setDirectSrc(videoProxyUrl(rd.url));
        setHlsSrc('');
        setIframeSrc('');
        setPlayerMode('movi');
      }
    }).catch(() => {});

  }, [destroyP2PClient, sourceId, tmdbId, type, imdbId, isTV, mediaId, buildIframeSrc]);

  const fallbackRegisteredSourcesThroughRelay = useCallback((
    sourceIds: string[],
    activeFallbackSrc: string,
  ) => {
    const fallbackIds = new Set(sourceIds);
    setQualityRenditions((current) => current.map((rendition) =>
      fallbackIds.has(rendition.source.id) && rendition.fallbackSrc
        ? { ...rendition, src: rendition.fallbackSrc, fallbackSrc: null }
        : rendition
    ));
    setDirectSrc(activeFallbackSrc);
  }, []);

  const selectRegisteredSource = useCallback(async (source: RegisteredSourceOption) => {
    const requestId = ++sourceSelectionIdRef.current;
    const playbackLoadId = playbackLoadIdRef.current;
    const registered = await resolveRegisteredSources(tmdbId, type, source.id, mediaId);
    if (
      sourceSelectionIdRef.current !== requestId ||
      playbackLoadIdRef.current !== playbackLoadId
    ) return undefined;
    if (!registered) return false;
    setResolvedMediaId(registered.resolvedMediaId || mediaId);
    setPlaybackToken(registered.playbackToken || '');
    setDirectMimeType(registered.mimeType);
    setDirectSrc(registered.src);
    setHlsSrc('');
    setIframeSrc('');
    setPlayerMode('movi');
    setRegisteredSources(registered.sources || []);
    setActiveRegisteredSource(registered.activeSource || source);
    if (registered.rendition) {
      setQualityRenditions((current) => {
        if (current.length < 2) return [registered.rendition];
        const sameRendition = (rendition: RegisteredQualityRendition) =>
          registeredSourceVariantKey(rendition.source) === registeredSourceVariantKey(registered.rendition.source) &&
          registeredSourceRenditionLabel(rendition.source, null) ===
            registeredSourceRenditionLabel(registered.rendition.source, null);
        const matchingIndex = current.findIndex(sameRendition);
        if (matchingIndex < 0) return [...current, registered.rendition];
        return current.map((rendition, index) => index === matchingIndex ? registered.rendition : rendition);
      });
    }
    return true;
  }, [tmdbId, type, mediaId]);

  const activateRegisteredRendition = useCallback((rendition: RegisteredQualityRendition) => {
    setActiveRegisteredSource(rendition.source);
    setPlaybackToken(rendition.playbackToken);
    setDirectMimeType(rendition.mimeType);
  }, []);

  const downloadRegisteredSource = useCallback(async (source: RegisteredSourceOption) => {
    if (source.provider === 'direct' && source.telegramUrl) {
      window.location.assign(source.telegramUrl);
      return;
    }
    if (!resolvedMediaId) throw new Error('Media item is not ready for download.');
    const csrf = document.cookie.split('; ').find((entry) => entry.startsWith('movi4u_csrf='))?.split('=')[1] || '';
    const response = await fetch(`${API_BASE}/media/${encodeURIComponent(resolvedMediaId)}/download`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
      },
      body: JSON.stringify({ sourceId: source.id }),
      signal: AbortSignal.timeout(15000),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || typeof result?.downloadUrl !== 'string') {
      throw new Error(result?.error || 'Could not authorize this download.');
    }
    window.location.assign(new URL(result.downloadUrl, window.location.origin).toString());
  }, [resolvedMediaId]);

  const deleteMedia = useCallback(async () => {
    if (!resolvedMediaId) throw new Error('Media item is not ready to delete.');
    const csrf = document.cookie.split('; ').find((entry) => entry.startsWith('movi4u_csrf='))?.split('=')[1] || '';
    const response = await fetch(`${API_BASE}/owner/media/${encodeURIComponent(resolvedMediaId)}`, {
      method: 'DELETE',
      credentials: 'include',
      headers: {
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
      },
      signal: AbortSignal.timeout(30000),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || result?.deleted !== true) {
      if (response.status === 401) setIsOwner(false);
      if (response.status === 401) throw new Error('Session expired. Sign in again.');
      throw new Error(result?.error || 'Could not delete this title.');
    }
    window.location.assign(import.meta.env.BASE_URL);
  }, [resolvedMediaId]);

  const retryPlayback = useCallback(async () => {
    if (resolvedMediaId) {
      const csrf = document.cookie.split('; ').find((entry) => entry.startsWith('movi4u_csrf='))?.split('=')[1] || '';
      try {
        const response = await fetch(`${API_BASE}/media/${encodeURIComponent(resolvedMediaId)}/refresh-links`, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
          },
          body: '{}',
          signal: AbortSignal.timeout(120000),
        });
        if (!response.ok) {
          const result = await response.json().catch(() => null);
          throw new Error(result?.error || `Link refresh failed (HTTP ${response.status}).`);
        }
      } catch (error) {
        console.error("Force link refresh failed.", error);
      }
    }
    await load(currentSeason, currentEpisode);
  }, [resolvedMediaId, load, currentSeason, currentEpisode]);

  useEffect(() => {
    if (hasMedia) void load(initSeason, initEpisode);
  }, [hasMedia, initSeason, initEpisode, load]);

  const selectEpisode = useCallback((season: number, episode: number) => {
    setCurrentSeason(season);
    setCurrentEpisode(episode);
    setShowEpisodePanel(false);
    setAutoFs(!!document.fullscreenElement);
    void load(season, episode);
  }, [load]);

  const goNextEpisode = useCallback(() => {
    if (currentEpisode < totalEpisodes) {
      selectEpisode(currentSeason, currentEpisode + 1);
    } else if (currentSeason < totalSeasons) {
      selectEpisode(currentSeason + 1, 1);
    }
  }, [currentEpisode, totalEpisodes, currentSeason, totalSeasons, selectEpisode]);

  const hasNextEpisode = isTV && (currentEpisode < totalEpisodes || currentSeason < totalSeasons);

  const startP2P = useCallback(async (torrent: BrowserTorrentSource) => {
    const requestId = ++p2pLoadIdRef.current;
    if (p2pMessageTimeoutRef.current) {
      clearTimeout(p2pMessageTimeoutRef.current);
      p2pMessageTimeoutRef.current = null;
    }
    setP2pMessage('Loading browser torrent support…');
    let WT;
    try {
      WT = await loadWebTorrent();
    } catch (error) {
      if (p2pLoadIdRef.current !== requestId) return;
      console.error('[peer-to-peer]', error);
      setP2pMessage('Browser torrent support could not load. Please try again.');
      p2pMessageTimeoutRef.current = setTimeout(() => setP2pMessage(''), 5000);
      return;
    }
    if (p2pLoadIdRef.current !== requestId) return;
    setP2pMessage('');
    destroyP2PClient();
    const sessionId = p2pLoadIdRef.current;
    setP2pActive(true);
    setP2pProg(0);
    setP2pSpeed(0);
    setIframeSrc('');
    setHlsSrc('');
    setDirectSrc('');
    setPlayerMode('movi');
    setAppMode('playing');

    let client: any;
    try {
      client = new WT();
    } catch (error) {
      console.error('[peer-to-peer]', error);
      setP2pActive(false);
      void load(currentSeason, currentEpisode);
      setP2pMessage('Peer-to-peer playback failed. Returning to regular playback.');
      p2pMessageTimeoutRef.current = setTimeout(() => setP2pMessage(''), 5000);
      return;
    }
    wtRef.current = client;
    const handleP2PFailure = (error: unknown) => {
      if (wtRef.current !== client) return;
      console.error('[peer-to-peer]', error);
      destroyP2PClient();
      void load(currentSeason, currentEpisode);
      setP2pMessage('Peer-to-peer playback failed. Returning to regular playback.');
      p2pMessageTimeoutRef.current = setTimeout(() => setP2pMessage(''), 5000);
    };
    try {
      client.on('error', handleP2PFailure);
      client.add(browserCompatibleMagnet(torrent.magnetUri, torrent.label), (t: any) => {
        if (wtRef.current !== client || p2pLoadIdRef.current !== sessionId) return;
        const files = Array.isArray(t?.files) ? t.files : [];
        const file = files
          .filter((f: any) => /\.(mp4|mkv|avi|mov|webm)$/i.test(f.name))
          .sort((left: any, right: any) => (right.length || 0) - (left.length || 0))[0];
        if (!file) {
          handleP2PFailure(new Error('Torrent did not contain a supported video file.'));
          return;
        }
        const video = videoRef.current;
        if (!video) {
          handleP2PFailure(new Error('The peer-to-peer video element is unavailable.'));
          return;
        }
        try {
          file.renderTo(video, (error: any) => {
            if (error) handleP2PFailure(error);
          });
        } catch (error) {
          handleP2PFailure(error);
          return;
        }
        if (p2pProgressIntervalRef.current) clearInterval(p2pProgressIntervalRef.current);
        const progressInterval = setInterval(() => {
          if (wtRef.current !== client) {
            clearInterval(progressInterval);
            if (p2pProgressIntervalRef.current === progressInterval) {
              p2pProgressIntervalRef.current = null;
            }
            return;
          }
          setP2pProg(Math.round((t.progress || 0) * 100));
          setP2pSpeed(Math.round((t.downloadSpeed || 0) / 1024));
        }, 1000);
        p2pProgressIntervalRef.current = progressInterval;
      });
    } catch (error) {
      handleP2PFailure(error);
    }
  }, [currentEpisode, currentSeason, destroyP2PClient, load]);

  useEffect(() => {
    if (!autoTorrentPending || p2pActive || !qualities.length) return;
    setAutoTorrentPending(false);
    setActiveQ(qualities[0].id);
    startP2P(qualities[0]);
  }, [autoTorrentPending, p2pActive, qualities, startP2P]);

  const triggerP2P = useCallback(() => {
    if (p2pActive) {
      void load(currentSeason, currentEpisode);
      return;
    }
    const t = qualities.find(q => q.id === activeQ) ?? qualities[0];
    if (t) startP2P(t);
  }, [p2pActive, load, currentSeason, currentEpisode, qualities, activeQ, startP2P]);

  const switchQuality = useCallback((sourceId: string) => {
    const t = qualities.find((source) => source.id === sourceId);
    if (t) { setActiveQ(sourceId); startP2P(t); }
  }, [qualities, startP2P]);

  const refreshRegisteredTorrentSources = useCallback(async () => {
    const url = resolvedMediaId
      ? `${API_BASE}/media/${encodeURIComponent(resolvedMediaId)}/sources`
      : `${API_BASE}/media/by-tmdb/${encodeURIComponent(tmdbId)}/${encodeURIComponent(type === 'tv' ? 'tv' : 'movie')}`;
    const response = await fetch(url, {
      credentials: 'include',
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error('Could not refresh registered sources.');
    const data = await response.json() as { sources?: unknown };
    const sources = Array.isArray(data.sources) ? data.sources as RegisteredSourceOption[] : [];
    const torrents = browserTorrentSources(sources);
    setRegisteredSources(sources);
    setQualities(torrents);
    setActiveQ(torrents[0]?.id ?? '');
    setCanP2P(torrents.length > 0);
    return torrents;
  }, [resolvedMediaId, tmdbId, type]);

  const selectPlaybackSource = useCallback((mode: PlaybackSourceMode) => {
    const selectionId = ++sourceSelectionIdRef.current;
    setPlaybackSourceMode(mode);
    setPlaybackSourceMessage('');
    setAutoTorrentPending(false);
    const isPlayableCatalogSource = (source: RegisteredSourceOption | null) =>
      source?.provider !== 'torrent' && source?.supportsStreaming === true;
    const catalogSource = isPlayableCatalogSource(activeRegisteredSource)
      ? activeRegisteredSource
      : registeredSources.find((source) => isPlayableCatalogSource(source));
    const torrent = qualities[0];
    if (mode === 'auto') {
      // Prefer indexed sources, then the external embed, then peer-to-peer.
      if (catalogSource) {
        if (p2pActive || playerMode !== 'movi' || activeRegisteredSource?.id !== catalogSource.id) {
          destroyP2PClient();
          setP2pActive(false);
          void selectRegisteredSource(catalogSource);
        }
      } else if (buildIframeSrc(currentSeason, currentEpisode)) {
        switchToProviderEmbed(currentSeason, currentEpisode);
      } else if (torrent) {
        setActiveQ(torrent.id);
        startP2P(torrent);
      } else {
        // Nothing available — trigger background search, then load
        if (tmdbId) {
          const titleEnc = encodeURIComponent(title || '');
          const yr = year || '';
          const mt = isTV ? 'tv' : 'movie';
          fetch(`${API_BASE}/on-demand?tmdbId=${encodeURIComponent(tmdbId)}&type=${mt}&title=${titleEnc}&year=${yr}`,
            { credentials: 'include', signal: AbortSignal.timeout(90000) }).catch(() => {});
        }
        void load(currentSeason, currentEpisode);
      }
      return;
    }
    if (mode === 'quality') {
      if (!catalogSource) {
        // No catalog sources yet — auto-trigger search to find DDL sources
        setPlaybackSourceMessage('Searching for download sources…');
        void (async () => {
          // Fire fzsearch for this title in the background
          if (tmdbId) {
            const titleForSearch = encodeURIComponent(title || '');
            const yearForSearch = year || '';
            const mediaType = isTV ? 'tv' : 'movie';
            // Trigger on-demand (TMDB-id based, most reliable)
            fetch(
              `${API_BASE}/on-demand?tmdbId=${encodeURIComponent(tmdbId)}&type=${mediaType}&title=${titleForSearch}&year=${yearForSearch}`,
              { credentials: 'include', signal: AbortSignal.timeout(90000) }
            ).catch(() => {});
            // Also trigger fzsearch (site scraping)
            fetch(
              `${API_BASE}/fzsearch?query=${titleForSearch}&year=${yearForSearch}&type=${mediaType}`,
              { credentials: 'include', signal: AbortSignal.timeout(10000) }
            ).catch(() => {});
          }
          // Poll for sources every 5s for up to 60s
          for (let i = 0; i < 12; i++) {
            await new Promise<void>(r => setTimeout(r, 5000));
            if (sourceSelectionIdRef.current !== selectionId) return;
            // Re-load sources by refreshing
            const allSources = await refreshRegisteredTorrentSources().catch(() => [] as BrowserTorrentSource[]);
            // registeredSources state is updated by refreshRegisteredTorrentSources
            // Re-check for catalog sources (non-torrent, streamable)
            const freshCatalog = registeredSources.find(s => isPlayableCatalogSource(s));
            if (freshCatalog) {
              setPlaybackSourceMessage('');
              destroyP2PClient();
              setP2pActive(false);
              void selectRegisteredSource(freshCatalog);
              return;
            }
          }
          if (sourceSelectionIdRef.current === selectionId) {
            setPlaybackSourceMessage('No download sources found for this title.');
          }
        })();
        return;
      }
      if (!p2pActive && playerMode === 'movi' && activeRegisteredSource?.id === catalogSource.id) return;
      destroyP2PClient();
      setP2pActive(false);
      void selectRegisteredSource(catalogSource);
    } else if (mode === 'speed') {
      // Try streaming providers in order until one works
      setPlaybackSourceMessage('Finding a stream…');
      void (async () => {
        // All embed servers in priority order (TMDB-ID based, no scraping)
        const embedServers: Array<{ server: string; label: string }> = [
          { server: 'moviesapi',  label: 'MoviesAPI' },
          { server: 'cinezo',     label: 'Cinezo' },
          { server: 'cinesrc',    label: 'CineSrc' },
          { server: 'peestream',  label: 'PeeStream' },
          { server: 'flaxmovies', label: 'FlaxMovies' },
          { server: 'videasy',    label: 'Videasy' },
          { server: 'vidsrc',     label: 'VidSrc' },
          { server: 'default',    label: 'Default embed' },
        ];

        // Try each embed server — they need tmdbId or imdbId to work
        if (tmdbId || imdbId) {
          for (const { server, label } of embedServers) {
            if (sourceSelectionIdRef.current !== selectionId) return;
            const src = buildIframeSrc(currentSeason, currentEpisode, server);
            if (!src) continue;
            // Probe through our API because external providers generally block browser CORS.
            try {
              const probe = await fetch(`${API_BASE}/embed-probe?url=${encodeURIComponent(src)}`, {
                signal: AbortSignal.timeout(6000),
              });
              const result = probe.ok ? await probe.json().catch(() => null) : null;
              if (result?.available === true) {
                setPlaybackSourceMessage('');
                playbackLoadIdRef.current += 1;
                destroyP2PClient();
                setP2pActive(false);
                setActiveRegisteredSource(null);
                setIframeSrc(src);
                setIframeServer(server);
                setHlsSrc('');
                setDirectSrc('');
                setPlayerMode('iframe');
                setAppMode('playing');
                return;
              }
            } catch {
              // Provider probe failed — try the next provider.
            }
          }
        }

        // Fallback to VidLink HLS (requires API call to resolve)
        if (sourceSelectionIdRef.current !== selectionId) return;
        setPlaybackSourceMessage('Trying VidLink stream…');
        const url = vidlinkUrlRef.current || await resolveVidLink({
          tmdbId,
          type,
          season: isTV ? currentSeason : undefined,
          episode: isTV ? currentEpisode : undefined,
        }).catch(() => null);

        if (sourceSelectionIdRef.current !== selectionId) return;
        if (url) {
          playbackLoadIdRef.current += 1;
          destroyP2PClient();
          setP2pActive(false);
          setActiveRegisteredSource(null);
          setIframeSrc('');
          setHlsSrc(url);
          setDirectSrc('');
          setPlayerMode('movi');
          setAppMode('playing');
          setPlaybackSourceMessage('');
          return;
        }

        if (sourceSelectionIdRef.current === selectionId) {
          setPlaybackSourceMessage('No streaming source is available for this title. Try Quality or Torrent.');
        }
      })();
    } else if (mode === 'torrent') {
      if (torrent) {
        setActiveQ(torrent.id);
        startP2P(torrent);
      } else {
        setPlaybackSourceMessage('Searching for torrent sources…');
        void (async () => {
          // First refresh existing sources
          const existing = await refreshRegisteredTorrentSources().catch(() => []);
          if (sourceSelectionIdRef.current !== selectionId) return;
          if (existing.length) {
            setPlaybackSourceMessage('');
            setActiveQ(existing[0].id);
            startP2P(existing[0]);
            return;
          }
          // No torrents — auto-discover from YTS/Torrentio
          setPlaybackSourceMessage('Finding torrent sources via YTS & Torrentio…');
          const mediaIdForDiscover = resolvedMediaId;
          if (mediaIdForDiscover) {
            try {
              await fetch(`${API_BASE}/media/${encodeURIComponent(mediaIdForDiscover)}/discover-torrents`, {
                method: 'POST',
                credentials: 'include',
                signal: AbortSignal.timeout(30000),
              });
            } catch { /* ignore, just try to refresh after */ }
          }
          if (sourceSelectionIdRef.current !== selectionId) return;
          // Re-fetch sources after discovery
          const discovered = await refreshRegisteredTorrentSources().catch(() => []);
          if (sourceSelectionIdRef.current !== selectionId) return;
          if (discovered.length) {
            setPlaybackSourceMessage('');
            setActiveQ(discovered[0].id);
            startP2P(discovered[0]);
          } else {
            setPlaybackSourceMessage('No torrent sources found for this title.');
          }
        })();
      }
    }
  }, [
    buildIframeSrc,
    currentEpisode,
    currentSeason,
    isTV,
    tmdbId,
    type,
    destroyP2PClient,
    activeRegisteredSource,
    p2pActive,
    playerMode,
    load,
    qualities,
    registeredSources,
    refreshRegisteredTorrentSources,
    selectRegisteredSource,
    startP2P,
    switchToProviderEmbed,
    resolvedMediaId,
    title,
    year,
    imdbId,
    resolveVidLink,
  ]);

  if (!hasMedia) return p.get('library') === '1' ? <LibraryHome /> : <DiscoverHome />;

  const resolvedTitle = detailMeta?.title || title || 'Untitled';
  const resolvedBackdrop = detailMeta?.backdropPath || poster || '';
  const resolvedPoster = detailMeta?.posterPath || poster || '';
  const resolvedYear = year || (detailMeta?.releaseDate || detailMeta?.firstAirDate || '').slice(0, 4);
  return (
    <div className="m4u-page-shell">
      <Navbar activePage="detail" />

      <main className={`watch-shell${theaterMode ? ' is-theater-mode' : ''}`}>
        <div className="watch-primary">
          <div className="watch-stage">
            {appMode === 'loading' ? (
              <StageLoading backdrop={resolvedBackdrop} title={resolvedTitle} />
            ) : appMode === 'error' ? (
              <StageError
                backdrop={resolvedBackdrop}
                title={resolvedTitle}
                onRetry={() => void load(currentSeason, currentEpisode)}
              />
            ) : playerMode === 'iframe' && iframeSrc ? (
              <IframePlayer
                src={iframeSrc}
                title={resolvedTitle}
                backdrop={resolvedBackdrop}
                year={resolvedYear}
                isTV={isTV}
                currentSeason={currentSeason}
                currentEpisode={currentEpisode}
                theaterMode={theaterMode}
                onToggleTheaterMode={() => setTheaterMode((value) => !value)}
              />
            ) : (
              <Suspense fallback={<StageLoading backdrop={resolvedBackdrop} title={resolvedTitle} />}>
                <CinePlayer
                  theaterMode={theaterMode}
                  onToggleTheaterMode={() => setTheaterMode((value) => !value)}
                  mediaId={resolvedMediaId || undefined}
                  playbackToken={playbackToken || undefined}
                  hlsSrc={hlsSrc || undefined}
                  directSrc={directSrc || undefined}
                  directMimeType={directMimeType}
                  p2pVideoRef={videoRef}
                  poster={resolvedPoster}
                  backdrop={resolvedBackdrop}
                  title={resolvedTitle}
                  year={resolvedYear}
                  canP2P={canP2P}
                  p2pActive={p2pActive}
                  p2pMessage={p2pMessage}
                  p2pProgress={p2pProg}
                  p2pSpeed={p2pSpeed}
                  onP2P={triggerP2P}
                  qualities={qualities}
                  activeQ={activeQ}
                  onQuality={switchQuality}
                  isTV={isTV}
                  currentSeason={currentSeason}
                  currentEpisode={currentEpisode}
                  hasNextEpisode={hasNextEpisode}
                  onNextEpisode={isTV ? goNextEpisode : undefined}
                  onOpenEpisodes={isTV ? () => setShowEpisodePanel(true) : undefined}
                  showEpisodePanel={showEpisodePanel}
                  tmdbId={tmdbId}
                  onSelectEpisode={selectEpisode}
                  onCloseEpisodePanel={() => setShowEpisodePanel(false)}
                  autoFullscreen={autoFs}
                  onAutoFsDone={() => setAutoFs(false)}
                  initialPosition={resumePosition}
                  onPlaybackUpdate={updatePlayback}
                  onRetry={retryPlayback}
                  registeredSources={registeredSources}
                  activeRegisteredSource={activeRegisteredSource}
                  qualityRenditions={qualityRenditions}
                  runtimeMinutes={detailMeta?.runtime ?? null}
                  onRegisteredRenditionActive={activateRegisteredRendition}
                  onRegisteredSourceRelayFallback={fallbackRegisteredSourcesThroughRelay}
                  onRegisteredSourceSelect={selectRegisteredSource}
                />
              </Suspense>
            )}
          </div>

          <WatchDetailsSection
            title={resolvedTitle}
            mediaType={isTV ? 'tv' : 'movie'}
            tmdbId={tmdbId}
            poster={resolvedPoster}
            overview={overview}
            year={resolvedYear}
            isLiked={libraryItem.liked}
            isWatchlisted={libraryItem.watchlisted}
            onToggleLike={() => toggleLibraryValue('liked')}
            onToggleWatchlist={() => toggleLibraryValue('watchlisted')}
            onOpenLibrary={openLibrary}
            libraryError={libraryError}
            detail={detailMeta}
            activeSource={activeRegisteredSource}
            availableSources={registeredSources}
            onDownloadSource={downloadRegisteredSource}
            onPlaySource={(source) => {
              setPlaybackSourceMode('quality');
              return selectRegisteredSource(source);
            }}
            isOwner={isOwner}
            onDeleteMedia={deleteMedia}
            onOpenEpisodes={isTV ? () => setShowEpisodePanel(true) : undefined}
            playbackSourceValue={playbackSourceMode}
            playbackSourceMessage={playbackSourceMessage}
            onSelectPlaybackSource={selectPlaybackSource}
          />
        </div>

        {!theaterMode && (
          <MoreLikeThisSidebar
            currentTitle={resolvedTitle}
            currentTmdbId={tmdbId}
            mediaType={isTV ? 'tv' : 'movie'}
            recommendations={detailMeta?.recommendations ?? []}
          />
        )}
      </main>

      <footer className="m4u-footer">
        <div className="m4u-footer-brand">
          <span className="m4u-brand">
            <span className="m4u-brand-mark" aria-hidden="true">
              <Play size={10} fill="currentColor" strokeWidth={0} />
            </span>
            <span className="m4u-brand-word">Movi4u</span>
          </span>
          <span className="m4u-footer-copy">Private cinema &amp; local playback</span>
        </div>
        <div className="m4u-footer-links">
          <a href={import.meta.env.BASE_URL}>Discover</a>
          <a href={`${import.meta.env.BASE_URL}?library=1`}>Library</a>
        </div>
      </footer>
    </div>
  );
}
