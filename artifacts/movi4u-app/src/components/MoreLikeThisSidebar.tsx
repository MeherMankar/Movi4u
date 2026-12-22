import { useEffect, useMemo, useState } from "react";
import { Star } from "lucide-react";
import type { WatchRecommendation } from "./WatchDetailsSection";
import { fetchTmdbPreviewMeta } from "./PosterArt";

interface IndexedItem {
  id: string;
  tmdbId: number | null;
  mediaType: "movie" | "tv";
  title: string;
  releaseYear: number | null;
  overview: string;
  sourceCount: number;
  posterPath?: string | null;
  backdropPath?: string | null;
}

interface MoreLikeThisSidebarProps {
  currentTitle: string;
  currentTmdbId: string;
  mediaType: "movie" | "tv";
  recommendations: WatchRecommendation[];
}

interface SidebarEntry {
  key: string;
  tmdbId: number | null;
  title: string;
  mediaType: "movie" | "tv";
  year: string;
  badge: string;
  rating: number | null;
  tags: string[];
  posterPath: string | null;
  backdropPath: string | null;
  href: string;
  metaRight: string;
}

function buildWatchHref(entry: {
  tmdbId?: number | null;
  mediaId?: string;
  mediaType: "movie" | "tv";
  title: string;
  year?: string;
  poster?: string | null;
}) {
  if (entry.mediaId && !entry.tmdbId) {
    const params = new URLSearchParams({
      type: entry.mediaType,
      mediaId: entry.mediaId,
      title: entry.title,
    });
    if (entry.year) params.set("year", entry.year);
    return `${import.meta.env.BASE_URL}?${params.toString()}`;
  }
  if (entry.tmdbId) {
    const params = new URLSearchParams({
      type: entry.mediaType,
      id: String(entry.tmdbId),
      title: entry.title,
    });
    if (entry.year) params.set("year", entry.year);
    if (entry.poster) params.set("poster", entry.poster);
    return `${import.meta.env.BASE_URL}?${params.toString()}`;
  }
  return import.meta.env.BASE_URL;
}

function tmdbImageUrl(path: string, size: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  return `https://image.tmdb.org/t/p/${size}${path.startsWith("/") ? path : `/${path}`}`;
}

function normalizeTitle(title: string): string {
  return title.normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

async function fetchBackdropByTitle(
  title: string,
  mediaType: "movie" | "tv",
  year: string,
): Promise<string | null> {
  const params = new URLSearchParams({ type: mediaType, query: title, page: "1" });
  try {
    const response = await fetch(`/api/catalog?${params.toString()}`);
    if (!response.ok) return null;
    const data = await response.json() as {
      results?: Array<{ title?: unknown; releaseDate?: unknown; backdropPath?: unknown }>;
    };
    const normalizedTitle = normalizeTitle(title);
    const matches = (Array.isArray(data.results) ? data.results : [])
      .filter((item) => typeof item.title === "string" &&
        normalizeTitle(item.title) === normalizedTitle);
    const match = matches.find((item) =>
      !year || typeof item.releaseDate !== "string" || item.releaseDate.slice(0, 4) === year
    ) || matches[0];
    return typeof match?.backdropPath === "string" ? match.backdropPath : null;
  } catch {
    return null;
  }
}

export default function MoreLikeThisSidebar({
  currentTitle,
  currentTmdbId,
  mediaType,
  recommendations,
}: MoreLikeThisSidebarProps) {
  const [indexedItems, setIndexedItems] = useState<IndexedItem[]>([]);
  const [fetchedBackdrops, setFetchedBackdrops] = useState<Record<string, string | null>>({});

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/indexed-media?page=1&type=${encodeURIComponent(mediaType)}`, {
      signal: controller.signal,
    })
      .then((response) => (response.ok ? response.json() : { results: [] }))
      .then((data) => setIndexedItems(Array.isArray(data.results) ? data.results : []))
      .catch(() => setIndexedItems([]));
    return () => controller.abort();
  }, [mediaType]);

  const entries = useMemo<SidebarEntry[]>(() => {
    const normalizedCurrent = currentTitle.trim().toLowerCase();
    const seen = new Set<string>();
    const list: SidebarEntry[] = [];

    for (const item of indexedItems) {
      if (currentTmdbId && item.tmdbId && String(item.tmdbId) === currentTmdbId) continue;
      if (normalizedCurrent && item.title.trim().toLowerCase() === normalizedCurrent) continue;
      const dedupeKey = item.tmdbId ? `tmdb:${item.tmdbId}` : `id:${item.id}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      list.push({
        key: dedupeKey,
        tmdbId: item.tmdbId,
        title: item.title,
        mediaType: item.mediaType,
        year: item.releaseYear ? String(item.releaseYear) : "",
        badge: item.mediaType === "tv" ? "TV" : "HD",
        rating: null,
        tags: [`${item.sourceCount} ${item.sourceCount === 1 ? "source" : "sources"}`],
        posterPath: item.posterPath || null,
        backdropPath: item.backdropPath || null,
        href: buildWatchHref({
          tmdbId: item.tmdbId,
          mediaId: item.id,
          mediaType: item.mediaType,
          title: item.title,
          year: item.releaseYear ? String(item.releaseYear) : "",
        }),
        metaRight: item.releaseYear ? String(item.releaseYear) : "",
      });
    }

    for (const rec of recommendations) {
      if (currentTmdbId && String(rec.id) === currentTmdbId) continue;
      if (normalizedCurrent && rec.title.trim().toLowerCase() === normalizedCurrent) continue;
      const dedupeKey = `tmdb:${rec.id}`;
      const existingIdx = list.findIndex((entry) => entry.key === dedupeKey);
      const year = rec.releaseDate ? rec.releaseDate.slice(0, 4) : "";
      if (existingIdx >= 0) {
        list[existingIdx] = {
          ...list[existingIdx],
          posterPath: rec.posterPath || list[existingIdx].posterPath,
          backdropPath: rec.backdropPath || list[existingIdx].backdropPath,
          badge: rec.rating ? rec.rating.toFixed(1) : list[existingIdx].badge,
          rating: rec.rating || null,
          tags: [
            ...(rec.language ? [rec.language.toUpperCase()] : []),
            ...list[existingIdx].tags,
          ],
          href: buildWatchHref({
            tmdbId: rec.id,
            mediaType: rec.mediaType,
            title: rec.title,
            year,
            poster: rec.posterPath,
          }),
        };
        continue;
      }
      seen.add(dedupeKey);
      list.push({
        key: dedupeKey,
        tmdbId: rec.id,
        title: rec.title,
        mediaType: rec.mediaType,
        year,
        badge: rec.rating ? rec.rating.toFixed(1) : rec.mediaType === "tv" ? "TV" : "HD",
        rating: rec.rating || null,
        tags: rec.language ? [rec.language.toUpperCase()] : [],
        posterPath: rec.posterPath || null,
        backdropPath: rec.backdropPath || null,
        href: buildWatchHref({
          tmdbId: rec.id,
          mediaType: rec.mediaType,
          title: rec.title,
          year,
          poster: rec.posterPath,
        }),
        metaRight: year,
      });
    }

    return list.slice(0, 12);
  }, [indexedItems, recommendations, currentTitle, currentTmdbId]);

  useEffect(() => {
    const missingBackdrops = entries.filter((entry) =>
      !entry.backdropPath && !(entry.key in fetchedBackdrops)
    );
    if (missingBackdrops.length === 0) return;

    let active = true;
    void Promise.all(missingBackdrops.map(async (entry) => {
      const meta = await fetchTmdbPreviewMeta(entry.tmdbId, entry.mediaType);
      const backdropPath = meta?.backdropPath ||
        await fetchBackdropByTitle(entry.title, entry.mediaType, entry.year);
      return [entry.key, backdropPath] as const;
    })).then((results) => {
      if (!active) return;
      setFetchedBackdrops((current) => ({
        ...current,
        ...Object.fromEntries(results),
      }));
    });

    return () => {
      active = false;
    };
  }, [entries, fetchedBackdrops]);

  if (entries.length === 0) return null;

  return (
    <aside className="watch-sidebar" aria-label="More like this">
      <div className="watch-sidebar-head">
        <h2>More like this</h2>
      </div>
      <div className="watch-related-list">
        {entries.map((entry) => (
          <a key={entry.key} className="watch-related-card" href={entry.href}>
            <div className="watch-related-thumb">
              {entry.backdropPath || fetchedBackdrops[entry.key] ? (
                <img
                  className="watch-related-landscape"
                  src={tmdbImageUrl(entry.backdropPath || fetchedBackdrops[entry.key] || "", "w300")}
                  alt={entry.title}
                  loading="lazy"
                />
              ) : (
                <div className="watch-related-thumb-fallback">
                  <span>{entry.title.slice(0, 18)}</span>
                </div>
              )}
              <span className="watch-related-badge">
                {entry.rating ? <Star size={10} strokeWidth={1.5} fill="currentColor" aria-hidden="true" /> : null}
                <span>{entry.badge}</span>
              </span>
              {entry.metaRight ? (
                <span className="watch-related-time">{entry.metaRight}</span>
              ) : null}
            </div>
            <div className="watch-related-copy">
              <strong>{entry.title}</strong>
              <span className="watch-related-sub">
                {[entry.year, entry.mediaType === "tv" ? "Series" : "Movie"].filter(Boolean).join(" · ")}
              </span>
              {entry.tags.length > 0 && (
                <div className="watch-related-tags">
                  {entry.tags.slice(0, 4).map((tag) => (
                    <span key={tag}>{tag}</span>
                  ))}
                </div>
              )}
            </div>
          </a>
        ))}
      </div>
    </aside>
  );
}
