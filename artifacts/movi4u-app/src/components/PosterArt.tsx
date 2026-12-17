import { useEffect, useState } from "react";
import { Film, Tv } from "lucide-react";

export interface TmdbPreviewMeta {
  posterPath: string | null;
  backdropPath: string | null;
  rating: number;
}

const metaCache = new Map<string, TmdbPreviewMeta>();
const inflightRequests = new Map<string, Promise<TmdbPreviewMeta | null>>();

export function fetchTmdbPreviewMeta(
  tmdbId: number | null | undefined,
  mediaType: "movie" | "tv",
): Promise<TmdbPreviewMeta | null> {
  if (!tmdbId) return Promise.resolve(null);
  const key = `${mediaType}:${tmdbId}`;
  const cached = metaCache.get(key);
  if (cached) return Promise.resolve(cached);

  const existing = inflightRequests.get(key);
  if (existing) return existing;

  const endpoint = mediaType === "tv" ? `/api/tv-detail/${tmdbId}` : `/api/movie-detail/${tmdbId}`;
  const request = fetch(endpoint)
    .then(async (response) => {
      if (!response.ok) return null;
      const data = await response.json();
      const meta: TmdbPreviewMeta = {
        posterPath: typeof data.posterPath === "string" ? data.posterPath : null,
        backdropPath: typeof data.backdropPath === "string" ? data.backdropPath : null,
        rating: typeof data.rating === "number" ? data.rating : 0,
      };
      metaCache.set(key, meta);
      return meta;
    })
    .catch(() => null)
    .finally(() => {
      inflightRequests.delete(key);
    });

  inflightRequests.set(key, request);
  return request;
}

export function useTmdbPreviewMeta(
  tmdbId: number | null | undefined,
  mediaType: "movie" | "tv",
  enabled = true,
): TmdbPreviewMeta | null {
  const key = tmdbId ? `${mediaType}:${tmdbId}` : "";
  const [meta, setMeta] = useState<TmdbPreviewMeta | null>(() => (key ? metaCache.get(key) ?? null : null));

  useEffect(() => {
    if (!enabled || !tmdbId) {
      setMeta(null);
      return;
    }
    const cached = metaCache.get(`${mediaType}:${tmdbId}`);
    if (cached) {
      setMeta(cached);
      return;
    }
    let active = true;
    void fetchTmdbPreviewMeta(tmdbId, mediaType).then((result) => {
      if (active && result) setMeta(result);
    });
    return () => {
      active = false;
    };
  }, [tmdbId, mediaType, enabled]);

  return meta;
}

const POSTER_PALETTES = [
  "linear-gradient(155deg, #241418 0%, #141218 55%, #0d0d11 100%)",
  "linear-gradient(155deg, #161c28 0%, #11131b 55%, #0c0d12 100%)",
  "linear-gradient(155deg, #1d1a14 0%, #151311 55%, #0c0c0e 100%)",
  "linear-gradient(155deg, #17211d 0%, #111615 55%, #0b0d0e 100%)",
  "linear-gradient(155deg, #221625 0%, #151219 55%, #0c0c10 100%)",
];

function hashTitle(title: string): number {
  let hash = 0;
  for (let i = 0; i < title.length; i += 1) {
    hash = (hash * 31 + title.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

interface PosterArtProps {
  title: string;
  mediaType: "movie" | "tv";
  releaseYear?: number | string | null;
  tmdbId?: number | null;
  posterPath?: string | null;
  className?: string;
  fetchRemote?: boolean;
}

export function PosterArt({
  title,
  mediaType,
  releaseYear,
  tmdbId,
  posterPath,
  className = "",
  fetchRemote = true,
}: PosterArtProps) {
  const remoteMeta = useTmdbPreviewMeta(tmdbId, mediaType, fetchRemote && !posterPath);
  const resolvedPath = posterPath ?? remoteMeta?.posterPath ?? null;
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [resolvedPath]);

  if (resolvedPath && !imgFailed) {
    const src = resolvedPath.startsWith("http")
      ? resolvedPath
      : `https://image.tmdb.org/t/p/w342${resolvedPath}`;
    return (
      <img
        className={`m4u-poster-img ${className}`}
        src={src}
        alt={title}
        loading="lazy"
        onError={() => setImgFailed(true)}
      />
    );
  }

  const palette = POSTER_PALETTES[hashTitle(title) % POSTER_PALETTES.length];
  const Icon = mediaType === "tv" ? Tv : Film;

  return (
    <div
      className={`m4u-poster-fallback ${className}`}
      style={{ background: palette }}
      role="img"
      aria-label={title}
    >
      <div className="m4u-poster-fallback-glow" aria-hidden="true" />
      <div className="m4u-poster-fallback-top">
        <span className="m4u-poster-type-chip">
          <Icon size={11} aria-hidden="true" />
          {mediaType === "tv" ? "Series" : "Movie"}
        </span>
        {releaseYear ? <span className="m4u-poster-year-chip">{releaseYear}</span> : null}
      </div>
      <div className="m4u-poster-fallback-bottom">
        <span className="m4u-poster-fallback-title">{title}</span>
      </div>
    </div>
  );
}

