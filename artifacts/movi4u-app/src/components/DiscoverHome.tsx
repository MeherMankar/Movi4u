import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "wouter";
import { CheckCircle2, ChevronLeft, ChevronRight, Clapperboard, Film, Info, Play, SlidersHorizontal, Tv, X } from "lucide-react";
import Navbar from "./Navbar";
import { PosterArt, useTmdbPreviewMeta } from "./PosterArt";

type CatalogType = "" | "movie" | "tv";

interface IndexedMedia {
  id: string;
  tmdbId: number | null;
  mediaType: "movie" | "tv";
  title: string;
  releaseYear: number | null;
  posterPath?: string | null;
  overview: string;
  sourceCount: number;
}

interface IndexedResponse {
  results: IndexedMedia[];
  page: number;
  totalPages: number;
  totalResults: number;
}

interface CatalogFilters {
  quality: string;
  language: string;
  year: string;
  season: string;
  episode: string;
  tag: string;
}

const EMPTY_CATALOG_FILTERS: CatalogFilters = {
  quality: "",
  language: "",
  year: "",
  season: "",
  episode: "",
  tag: "",
};

function buildIndexedMediaParams(
  page: number,
  type: CatalogType,
  query: string,
  filters: CatalogFilters,
) {
  const params = new URLSearchParams({ page: String(page), limit: "35" });
  if (type) params.set("type", type);
  if (query) params.set("query", query);
  if (filters.quality) params.set("quality", filters.quality);
  if (filters.language) params.set("language", filters.language);
  if (filters.year) params.set("year", filters.year);
  if (filters.season) params.set("season", filters.season);
  if (filters.episode) params.set("episode", filters.episode);
  if (filters.tag) params.set("tag", filters.tag);
  return params;
}

type OnDemandSearchStatus = "idle" | "searching" | "found" | "not_found" | "error";

interface OnDemandSearchResponse {
  status: "searching" | "found";
  jobId?: string;
}

export function buildFallbackSearchQueries(query: string): string[] {
  const normalized = query.trim().toLowerCase().replace(/\s+/g, " ");
  if (normalized.length < 5) return [];
  const variants = new Set<string>();
  if (normalized.endsWith("a")) variants.add(normalized.slice(0, -1));
  else variants.add(`${normalized}a`);
  for (let index = 0; index < normalized.length; index++) {
    const variant = `${normalized.slice(0, index)}${normalized.slice(index + 1)}`.replace(/\s+/g, " ").trim();
    if (variant.length >= 4) variants.add(variant);
  }
  return [...variants].filter((variant) => variant !== normalized).slice(0, 8);
}

function playerUrl(item: IndexedMedia) {
  const params = new URLSearchParams({
    type: item.mediaType,
    title: item.title,
  });
  if (item.tmdbId) params.set("id", String(item.tmdbId));
  else params.set("mediaId", item.id);
  if (item.releaseYear) params.set("year", String(item.releaseYear));
  if (item.overview) params.set("overview", item.overview);
  return `${import.meta.env.BASE_URL}?${params.toString()}`;
}

function detailHref(item: IndexedMedia): string | null {
  if (!item.tmdbId) return null;
  return item.mediaType === "tv" ? `/tv/${item.tmdbId}` : `/movie/${item.tmdbId}`;
}

function SpotlightBanner({ item }: { item: IndexedMedia }) {
  const meta = useTmdbPreviewMeta(item.tmdbId, item.mediaType, Boolean(item.tmdbId));
  const detailPath = detailHref(item);
  const backdropSrc = meta?.backdropPath
    ? `https://image.tmdb.org/t/p/w1280${meta.backdropPath}`
    : "";

  return (
    <section className="m4u-spotlight" aria-label="Catalog highlight">
      {backdropSrc ? (
        <div
          className="m4u-spotlight-bg"
          style={{ backgroundImage: `url(${backdropSrc})` }}
          aria-hidden="true"
        />
      ) : (
        <div className="m4u-spotlight-bg is-ambient" aria-hidden="true" />
      )}
      <div className="m4u-spotlight-scrim" aria-hidden="true" />

      <div className="m4u-spotlight-inner">
        <div className="m4u-spotlight-poster">
          <PosterArt
            title={item.title}
            mediaType={item.mediaType}
            releaseYear={item.releaseYear}
            tmdbId={item.tmdbId}
            posterPath={meta?.posterPath ?? null}
            fetchRemote={false}
          />
        </div>

        <div className="m4u-spotlight-copy">
          <div className="m4u-spotlight-meta">
            <span>{item.mediaType === "tv" ? "Series" : "Movie"}</span>
            {item.releaseYear ? <span>{item.releaseYear}</span> : null}
            {meta?.rating ? (
              <span>TMDB {meta.rating.toFixed(1)}</span>
            ) : null}
            <span className={`m4u-spotlight-source-count${item.sourceCount > 0 ? " is-available" : ""}`}>
              {item.sourceCount} {item.sourceCount === 1 ? "source" : "sources"}
            </span>
          </div>

          <h2 className="m4u-spotlight-title">{item.title}</h2>
          {item.overview ? (
            <p className="m4u-spotlight-overview">{item.overview}</p>
          ) : null}

          <div className="m4u-spotlight-actions">
            <a className="m4u-btn-primary" href={playerUrl(item)}>
              <Play size={16} fill="currentColor" aria-hidden="true" />
              <span>Watch now</span>
            </a>
            {detailPath && (
              <Link className="m4u-btn-secondary" href={detailPath}>
                <Info size={16} aria-hidden="true" />
                <span>Details</span>
              </Link>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function CatalogCard({ item }: { item: IndexedMedia }) {
  const detailPath = detailHref(item);
  const watchUrl = playerUrl(item);

  return (
    <article className="m4u-card">
      <div className="m4u-card-media">
        <a className="m4u-card-poster-link" href={watchUrl} aria-label={`Watch ${item.title}`}>
          <PosterArt
            title={item.title}
            mediaType={item.mediaType}
            releaseYear={item.releaseYear}
            tmdbId={item.tmdbId}
            posterPath={item.posterPath ?? null}
          />
        </a>

        <div className="m4u-card-overlay" aria-hidden="true">
          <a className="m4u-card-play-fab" href={watchUrl} tabIndex={-1} aria-label={`Play ${item.title}`}>
            <Play size={18} fill="currentColor" />
          </a>
        </div>

        <span className={`m4u-card-source-pill${item.sourceCount > 0 ? " is-count" : ""}`}>
          {item.sourceCount} {item.sourceCount === 1 ? "source" : "sources"}
        </span>

        {detailPath && (
          <Link
            className="m4u-card-info-btn"
            href={detailPath}
            aria-label={`Details for ${item.title}`}
            title="View details"
          >
            <Info size={14} aria-hidden="true" />
          </Link>
        )}
      </div>

      <div className="m4u-card-body">
        <h3>
          <a className="m4u-card-title" href={watchUrl}>
            {item.title}
          </a>
        </h3>
        <div className="m4u-card-meta">
          <span>{item.mediaType === "tv" ? "Series" : "Movie"}</span>
          {item.releaseYear ? (
            <>
              <span aria-hidden="true">·</span>
              <span>{item.releaseYear}</span>
            </>
          ) : null}
        </div>
      </div>
    </article>
  );
}

function TmdbPlaceholderCard({ item, onRequest, onSourcesFound }: {
  item: { id: number; title: string; releaseYear: number | null; mediaType: string; posterPath: string | null };
  onRequest: () => Promise<OnDemandSearchResponse>;
  onSourcesFound: () => void;
}) {
  const [searchStatus, setSearchStatus] = useState<OnDemandSearchStatus>("idle");
  const [jobId, setJobId] = useState("");
  const [requestError, setRequestError] = useState("");

  function markSourcesFound() {
    setSearchStatus("found");
    setJobId("");
    onSourcesFound();
  }

  useEffect(() => {
    if (searchStatus !== "searching" || !jobId) return;

    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let consecutiveFailures = 0;
    const deadline = Date.now() + 5 * 60 * 1000;

    const pollStatus = async () => {
      try {
        const response = await fetch(
          `/api/on-demand/status?jobId=${encodeURIComponent(jobId)}`,
          { signal: AbortSignal.timeout(10_000) },
        );
        if (response.status === 404) throw new Error("Search job expired.");
        if (!response.ok) throw new Error(`Search status request failed (${response.status}).`);
        const result = await response.json() as { status?: string };
        if (!active) return;
        consecutiveFailures = 0;

        if (result.status === "found") {
          markSourcesFound();
          return;
        }
        if (result.status === "not_found") {
          setSearchStatus("not_found");
          setJobId("");
          setRequestError("No playable sources were found. You can try again.");
          return;
        }
        if (result.status === "error") {
          setSearchStatus("error");
          setJobId("");
          setRequestError("The source search failed. You can try again.");
          return;
        }
        if (result.status !== "searching") {
          throw new Error("The source search returned an unknown status.");
        }
      } catch {
        if (!active) return;
        consecutiveFailures++;
        if (consecutiveFailures >= 3) {
          setSearchStatus("error");
          setJobId("");
          setRequestError("Could not check the search status. You can try again.");
          return;
        }
      }

      if (!active) return;
      if (Date.now() >= deadline) {
        setSearchStatus("error");
        setJobId("");
        setRequestError("The search is taking too long. You can try again.");
        return;
      }
      timer = setTimeout(() => { void pollStatus(); }, 2_500);
    };

    void pollStatus();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [jobId, onSourcesFound, searchStatus]);

  async function requestSources() {
    setSearchStatus("searching");
    setJobId("");
    setRequestError("");
    try {
      const result = await onRequest();
      if (result.status === "found") {
        markSourcesFound();
      } else if (result.jobId) {
        setJobId(result.jobId);
      } else {
        throw new Error("The source search did not return a job ID.");
      }
    } catch (error) {
      console.warn("Could not start source search.", error);
      setSearchStatus("error");
      setRequestError("Could not start the search. Please try again.");
    }
  }

  const buttonLabel = searchStatus === "searching"
    ? "Searching…"
    : searchStatus === "not_found" || searchStatus === "error"
      ? "Retry search"
      : "Find sources";

  const sourceLabel = searchStatus === "found"
    ? "Sources found"
    : searchStatus === "searching"
      ? "Searching…"
      : searchStatus === "not_found"
        ? "No sources"
        : searchStatus === "error"
          ? "Search failed"
          : "Not indexed";
  const watchUrl = playerUrl({
    id: String(item.id),
    tmdbId: item.id,
    mediaType: item.mediaType === "tv" ? "tv" : "movie",
    title: item.title,
    releaseYear: item.releaseYear,
    overview: "",
    sourceCount: 0,
  });

  return (
    <article className="m4u-card m4u-card--unindexed">
      <div className="m4u-card-media">
        <div className="m4u-card-poster-link">
          {item.posterPath ? (
            <img src={item.posterPath} alt={item.title} className="m4u-poster-img" loading="lazy" />
          ) : (
            <div className="m4u-unindexed-poster">
              <span>{item.title}</span>
            </div>
          )}
        </div>
        <span className={`m4u-card-source-pill${searchStatus === "found" ? " is-found" : ""}`} aria-live="polite">
          {sourceLabel}
        </span>
      </div>
      <div className="m4u-card-body">
        <h3>
          <span className="m4u-card-title">{item.title}</span>
        </h3>
        <div className="m4u-card-meta">
          <span>{item.mediaType === "tv" ? "Series" : "Movie"}</span>
          {item.releaseYear ? (
            <><span aria-hidden="true">·</span><span>{item.releaseYear}</span></>
          ) : null}
        </div>
        {searchStatus === "found" ? (
          <a className="m4u-btn-secondary is-compact m4u-unindexed-action" href={watchUrl}>
            Watch now
          </a>
        ) : (
          <button
            type="button"
            className="m4u-btn-secondary is-compact m4u-unindexed-action"
            disabled={searchStatus === "searching"}
            onClick={() => { void requestSources(); }}
          >
            {buttonLabel}
          </button>
        )}
        {requestError && <p className="m4u-unindexed-error" role="alert">{requestError}</p>}
      </div>
    </article>
  );
}

export default function DiscoverHome() {
  const initialQuery = new URLSearchParams(window.location.search).get("query") || "";
  const [type, setType] = useState<CatalogType>("");
  const [draftFilters, setDraftFilters] = useState<CatalogFilters>(EMPTY_CATALOG_FILTERS);
  const [filters, setFilters] = useState<CatalogFilters>(EMPTY_CATALOG_FILTERS);
  const [filterError, setFilterError] = useState("");
  const [term, setTerm] = useState(initialQuery);
  const [query, setQuery] = useState(initialQuery);
  const [page, setPage] = useState(1);
  const [catalog, setCatalog] = useState<IndexedResponse | null>(null);
  const [tmdbSearchResults, setTmdbSearchResults] = useState<Array<{ id: number; title: string; releaseYear: number | null; mediaType: string; posterPath: string | null }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [onDemandStatus, setOnDemandStatus] = useState<"idle" | "searching" | "pending" | "found" | "not_found">("idle");
  const [onDemandTitle, setOnDemandTitle] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);

  const refreshIndexedMedia = useCallback(async () => {
    const params = buildIndexedMediaParams(page, type, query, filters);
    try {
      const response = await fetch(`/api/indexed-media?${params.toString()}`, { cache: "no-store" });
      if (response.ok) setCatalog(await response.json() as IndexedResponse);
    } catch (cause) {
      console.warn("Could not refresh indexed search results.", cause);
    }
  }, [filters, page, query, type]);

  useEffect(() => {
    const controller = new AbortController();
    async function loadCatalog() {
      let pendingStatusTimer: ReturnType<typeof setTimeout> | undefined;
      setLoading(true);
      setError("");
      setOnDemandStatus("idle");
      setTmdbSearchResults([]);
      const params = buildIndexedMediaParams(page, type, query, filters);
      try {
        const response = await fetch(`/api/indexed-media?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Indexed media unavailable.");
        let data = await response.json() as IndexedResponse;
        if (query && (data.totalResults ?? 0) === 0) {
          const fallbackQueries = buildFallbackSearchQueries(query);
          const fallbackResults: IndexedResponse[] = [];
          for (let index = 0; index < fallbackQueries.length; index += 4) {
            const batch = fallbackQueries.slice(index, index + 4);
            const batchResults = await Promise.all(batch.map(async (fallbackQuery) => {
              const fallbackParams = new URLSearchParams(params);
              fallbackParams.set("query", fallbackQuery);
              try {
                const fallbackResponse = await fetch(`/api/indexed-media?${fallbackParams.toString()}`, {
                  signal: controller.signal,
                });
                if (!fallbackResponse.ok) return null;
                const fallbackData = await fallbackResponse.json() as IndexedResponse;
                return (fallbackData.totalResults ?? 0) > 0 ? fallbackData : null;
              } catch {
                return null;
              }
            }));
            fallbackResults.push(...batchResults.filter((result): result is IndexedResponse => result !== null));
          }
          if (fallbackResults.length) {
            const merged = new Map<string, IndexedMedia>();
            for (const fallbackData of fallbackResults) {
              for (const item of fallbackData.results ?? []) merged.set(item.id, item);
            }
            const first = fallbackResults[0];
            const totalResults = Math.max(merged.size, ...fallbackResults.map((result) => result.totalResults ?? 0));
            data = {
              ...first,
              results: [...merged.values()].slice(0, Number(params.get("limit")) || 35),
              totalResults,
              totalPages: Math.max(
                ...fallbackResults.map((result) => result.totalPages ?? 1),
                Math.ceil(totalResults / (Number(params.get("limit")) || 35)),
              ),
            };
          }
        }
        setCatalog(data);
        setLoading(false);

        const qWords = query.toLowerCase().split(/\s+/).filter((word) => word.length > 2);
        const matchingResults = (data.results ?? []).filter((item) => {
          const title = item.title.toLowerCase();
          return qWords.length > 0 && qWords.filter((word) => title.includes(word)).length / qWords.length >= 0.6;
        });
        const shouldEnrich = Boolean(
          query &&
          page === 1 &&
          (matchingResults.length === 0 || qWords.length <= 2),
        );
        if (shouldEnrich) {
          setOnDemandStatus("searching");
          setOnDemandTitle(query);
          pendingStatusTimer = setTimeout(() => {
            if (!controller.signal.aborted) setOnDemandStatus("pending");
          }, 4000);
        }

        const catalogSearchQueries = [query];
        async function fetchCatalogSearchResults(mediaType: string, pageNumber: number) {
          const responses = await Promise.all(catalogSearchQueries.map(async (variant) => {
            const searchParams = new URLSearchParams({
              query: variant,
              type: mediaType,
              page: String(pageNumber),
            });
            const result = await fetch(`/api/catalog?${searchParams.toString()}`, {
              signal: controller.signal,
            }).then((response) => response.ok
              ? response.json() as Promise<{
                  results?: Array<{
                    id: number;
                    title?: string;
                    name?: string;
                    releaseDate?: string;
                    release_date?: string;
                    first_air_date?: string;
                    posterPath?: string;
                    poster_path?: string;
                    media_type?: string;
                  }>
                }>
              : null).catch(() => null);
            return result?.results ?? [];
          }));
          const merged = new Map<number, {
            id: number;
            title?: string;
            name?: string;
            releaseDate?: string;
            release_date?: string;
            first_air_date?: string;
            posterPath?: string;
            poster_path?: string;
            media_type?: string;
          }>();
          for (const hit of responses.flat()) {
            if (hit.id) merged.set(hit.id, hit);
          }
          return { results: [...merged.values()] };
        }

        const fzSearchPromise = shouldEnrich
          ? (async (): Promise<"found" | null> => {
              const resolvedMediaType = type || "movie";
              const yearParam = filters.year ? `&year=${filters.year}` : "";
              const fzRes = await fetch(
                `/api/fzsearch?query=${encodeURIComponent(query)}&type=${resolvedMediaType}${yearParam}`,
                {
                  signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
                },
              );
              if (!fzRes.ok) return null;
              const fzData = await fzRes.json() as { status: string };
              if (fzData.status === "not_configured") return null;

              const statusParams = new URLSearchParams({
                query,
                type: resolvedMediaType,
              });
              if (filters.year) statusParams.set("year", filters.year);
              let matchCount = 0;
              let lastMatchTotal = 0;
              let stableRounds = 0;
              const searchDeadline = Date.now() + 180_000;
              for (let attempt = 0; attempt < 45 && Date.now() < searchDeadline; attempt++) {
                if (attempt > 0) {
                  await new Promise<void>((resolve) => setTimeout(resolve, 4000));
                }
                if (controller.signal.aborted) return null;
                const [pollData, statusData] = await Promise.all([
                  fetch(`/api/indexed-media?${params.toString()}`, {
                    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
                  }).then((response) => response.ok
                    ? response.json() as Promise<IndexedResponse>
                    : null).catch(() => null),
                  attempt % 2 === 0
                    ? fetch(`/api/fzsearch/status?${statusParams.toString()}`, {
                    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
                  }).then((response) => response.ok
                    ? response.json() as Promise<{ status: string }>
                    : null).catch(() => null)
                    : Promise.resolve(null),
                ]);
                if (controller.signal.aborted) return null;
                const matchingCount = (pollData?.results ?? []).filter((item) => {
                  const title = item.title.toLowerCase();
                  return qWords.length > 0 &&
                    qWords.filter((word) => title.includes(word)).length / qWords.length >= 0.6;
                }).length;
                if (matchingCount > 0 && pollData) {
                  setCatalog(pollData);
                  matchCount = matchingCount;
                  if (matchingCount === lastMatchTotal) {
                    stableRounds++;
                    if (stableRounds >= 2) return "found";
                  } else {
                    stableRounds = 0;
                    lastMatchTotal = matchingCount;
                  }
                }
                if (statusData?.status === "done" || statusData?.status === "error" ||
                    statusData?.status === "not_configured") {
                  return matchCount > 0 ? "found" : null;
                }
              }
              return matchCount > 0 ? "found" : null;
            })().catch((error) => {
              if (!controller.signal.aborted) {
                console.warn("Live catalog search failed.", error);
              }
              return null;
            })
          : null;

        // Also fetch TMDB results for the query and show films not yet indexed
        if (query && page === 1 && !controller.signal.aborted) {
          const resolvedType = type || "movie";
          const tmdbFetch = fetchCatalogSearchResults(resolvedType, 1);
          // Also fetch tv results if no type specified
          const tvFetch = !type ? fetchCatalogSearchResults("tv", 1) : Promise.resolve(null);

          const [tmdbData, tvData] = await Promise.all([tmdbFetch, tvFetch]);
          const indexedTmdbIds = new Set((data.results ?? []).map(r => r.tmdbId).filter(Boolean));
          const IMG = "https://image.tmdb.org/t/p/w342";
          const allTmdbHits = [
            ...(tmdbData?.results ?? []).map(h => ({ ...h, mt: resolvedType })),
            ...(tvData?.results ?? []).map(h => ({ ...h, mt: "tv" })),
          ];
          const now = new Date();
          const today = [
            now.getFullYear(),
            String(now.getMonth() + 1).padStart(2, "0"),
            String(now.getDate()).padStart(2, "0"),
          ].join("-");
          const unindexed = allTmdbHits
            .filter((hit) => {
              const releaseDate = hit.releaseDate ?? hit.release_date ?? hit.first_air_date ?? "";
              return /^\d{4}-\d{2}-\d{2}$/.test(releaseDate) && releaseDate <= today;
            })
            .filter(h => h.id && !indexedTmdbIds.has(h.id))
            .map(h => ({
              id: h.id,
              title: String(h.title ?? h.name ?? ""),
              releaseYear: Number((h.releaseDate ?? h.release_date ?? h.first_air_date ?? "").slice(0, 4)) || null,
              mediaType: (h as { mt: string }).mt,
              posterPath: (h.posterPath ?? h.poster_path) ? `${IMG}${h.posterPath ?? h.poster_path}` : null,
            }))
            .filter(h => h.title)
            .slice(0, 20);
          if (unindexed.length > 0 && !controller.signal.aborted) {
            setTmdbSearchResults(unindexed);
          }
        }

        if (fzSearchPromise) {
          const searchResult = await fzSearchPromise;
          if (pendingStatusTimer) clearTimeout(pendingStatusTimer);
          if (!controller.signal.aborted) {
            setOnDemandStatus(searchResult === "found" ? "found" : "not_found");
          }
        }
      } catch (cause) {
        if (!controller.signal.aborted) {
          setCatalog(null);
          setError(cause instanceof Error ? cause.message : "Indexed media unavailable.");
        }
      } finally {
        if (pendingStatusTimer) clearTimeout(pendingStatusTimer);
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void loadCatalog();
    return () => controller.abort();
  }, [type, query, page, filters]);

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage(1);
    setQuery(term.trim());
  }

  function clearSearch() {
    setTerm("");
    setQuery("");
    setPage(1);
  }

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const year = draftFilters.year.trim();
    const season = draftFilters.season.trim();
    const episode = draftFilters.episode.trim();
    if (year && !/^\d{4}$/.test(year)) {
      setFilterError("Enter a four-digit year.");
      return;
    }
    if (season && !/^[1-9]\d?$/.test(season)) {
      setFilterError("Enter a valid season number.");
      return;
    }
    if (episode && !/^[1-9]\d{0,2}$/.test(episode)) {
      setFilterError("Enter a valid episode number.");
      return;
    }
    setFilterError("");
    setFilters({
      quality: draftFilters.quality,
      language: draftFilters.language.trim().toLowerCase(),
      year,
      season,
      episode,
      tag: draftFilters.tag.trim(),
    });
    setPage(1);
  }

  function clearFilters() {
    setDraftFilters(EMPTY_CATALOG_FILTERS);
    setFilters(EMPTY_CATALOG_FILTERS);
    setFilterError("");
    setPage(1);
  }

  const hasActiveFilters = Object.values(filters).some(Boolean);
  const hasDraftFilters = Object.values(draftFilters).some(Boolean);
  const featuredItem =
    !loading && !error && !query && !hasActiveFilters && page === 1 && catalog && catalog.results.length > 0
      ? catalog.results[0]
      : null;

  return (
    <div className="m4u-page-shell">
      <Navbar
        activePage="discover"
        searchTerm={term}
        onSearchTermChange={setTerm}
        onSearchSubmit={submitSearch}
        onSearchClear={clearSearch}
      />

      <main className="m4u-main">
        {featuredItem ? (
          <SpotlightBanner item={featuredItem} />
        ) : (
          <section className="m4u-hero-intro" aria-labelledby="discover-title">
            <p className="m4u-eyebrow">Browse</p>
            <h1 id="discover-title">Movies and series</h1>
            <p className="m4u-subtitle">
              Find titles in the catalog, or open a video from your device
            </p>
          </section>
        )}

        <section className="m4u-toolbar" aria-label="Catalog filters">
          <div className="m4u-pill-tabs" role="group" aria-label="Media type">
            <button
              type="button"
              className={`m4u-pill-tab${type === "" ? " is-active" : ""}`}
              onClick={() => { setType(""); setPage(1); }}
              aria-pressed={type === ""}
            >
              <Clapperboard size={16} strokeWidth={1.5} aria-hidden="true" />
              <span>All titles</span>
            </button>
            <button
              type="button"
              className={`m4u-pill-tab${type === "movie" ? " is-active" : ""}`}
              onClick={() => { setType("movie"); setPage(1); }}
              aria-pressed={type === "movie"}
            >
              <Film size={16} strokeWidth={1.5} aria-hidden="true" />
              <span>Movies</span>
            </button>
            <button
              type="button"
              className={`m4u-pill-tab${type === "tv" ? " is-active" : ""}`}
              onClick={() => { setType("tv"); setPage(1); }}
              aria-pressed={type === "tv"}
            >
              <Tv size={16} strokeWidth={1.5} aria-hidden="true" />
              <span>Series</span>
            </button>
          </div>

          <div className="m4u-toolbar-meta">
            {query ? (
              <button type="button" className="m4u-active-filter-chip" onClick={clearSearch}>
                <span>“{query}”</span>
                <X size={12} strokeWidth={1.5} aria-hidden="true" />
              </button>
            ) : null}
            {!loading && !error && catalog ? (
              <span className="m4u-count-label">
                {catalog.totalResults} {catalog.totalResults === 1 ? "title" : "titles"}
              </span>
            ) : null}
            <button
              type="button"
              className={`m4u-btn-secondary is-compact m4u-filters-mobile-toggle${filtersOpen || hasActiveFilters ? " is-saved" : ""}`}
              onClick={() => setFiltersOpen((open) => !open)}
              aria-expanded={filtersOpen}
            >
              <SlidersHorizontal size={14} strokeWidth={1.5} aria-hidden="true" />
              <span>Filters{hasActiveFilters ? ` (${Object.values(filters).filter(Boolean).length})` : ""}</span>
            </button>
          </div>
        </section>

        <form className={`m4u-catalog-filters${filtersOpen ? " is-open" : ""}`} aria-label="Additional catalog filters" onSubmit={applyFilters}>
          <div className="m4u-catalog-filters-head">
            <SlidersHorizontal size={14} strokeWidth={1.5} aria-hidden="true" />
            <span>Filters</span>
            {hasActiveFilters && (
              <span className="m4u-filter-active-badge">
                {Object.values(filters).filter(Boolean).length} active
              </span>
            )}
          </div>
          <div className="m4u-catalog-filters-fields">
            <label>
              <span>Quality</span>
              <select
                aria-label="Quality"
                value={draftFilters.quality}
                onChange={(event) => setDraftFilters((current) => ({ ...current, quality: event.target.value }))}
              >
                <option value="">Any quality</option>
                <option value="2160p">2160p / 4K</option>
                <option value="1080p">1080p</option>
                <option value="720p">720p</option>
                <option value="480p">480p</option>
                <option value="360p">360p</option>
                <option value="unknown">Unknown quality</option>
              </select>
            </label>
            <label>
              <span>Language</span>
              <input
                aria-label="Language"
                type="text"
                maxLength={32}
                placeholder="e.g. hindi"
                value={draftFilters.language}
                onChange={(event) => setDraftFilters((current) => ({ ...current, language: event.target.value }))}
              />
            </label>
            <label>
              <span>Year</span>
              <input
                aria-label="Year"
                type="number"
                min={1880}
                max={new Date().getFullYear() + 5}
                step={1}
                placeholder="e.g. 2026"
                value={draftFilters.year}
                onChange={(event) => setDraftFilters((current) => ({ ...current, year: event.target.value }))}
              />
            </label>
            <label>
              <span>Season</span>
              <input
                aria-label="Season"
                type="number"
                min={1}
                max={99}
                step={1}
                placeholder="e.g. 2"
                value={draftFilters.season}
                onChange={(event) => setDraftFilters((current) => ({ ...current, season: event.target.value }))}
              />
            </label>
            <label>
              <span>Episode</span>
              <input
                aria-label="Episode"
                type="number"
                min={1}
                max={999}
                step={1}
                placeholder="e.g. 4"
                value={draftFilters.episode}
                onChange={(event) => setDraftFilters((current) => ({ ...current, episode: event.target.value }))}
              />
            </label>
            <label>
              <span>Tag / codec</span>
              <input
                aria-label="Tag or codec"
                type="text"
                maxLength={64}
                placeholder="e.g. x265 or web-dl"
                value={draftFilters.tag}
                onChange={(event) => setDraftFilters((current) => ({ ...current, tag: event.target.value }))}
              />
            </label>
            <div className="m4u-catalog-filters-actions">
              <button type="submit" className="m4u-btn-secondary is-compact">Apply filters</button>
              {(hasDraftFilters || hasActiveFilters) && (
                <button type="button" className="m4u-btn-ghost is-compact" onClick={clearFilters}>
                  Clear filters
                </button>
              )}
            </div>
          </div>
          {filterError && <span className="m4u-filter-error" role="alert">{filterError}</span>}
        </form>

        {error && (
          <div className="m4u-status-card is-error" role="alert">
            <strong>Indexed catalog unavailable</strong>
            <p>{error}</p>
          </div>
        )}

        {loading && (
          <div className="m4u-grid is-centered" aria-busy="true" aria-label="Loading catalog">
            {Array.from({ length: 10 }, (_, index) => (
              <div className="m4u-card-skeleton" key={index}>
                <div className="m4u-skeleton-poster" />
                <div className="m4u-skeleton-line" />
                <div className="m4u-skeleton-line is-short" />
              </div>
            ))}
          </div>
        )}

        {!loading && !error && catalog?.totalResults === 0 && tmdbSearchResults.length === 0 && (
          <div className="m4u-status-card">
            <strong>
              {query
                ? onDemandStatus === "searching"
                  ? `Looking for "${query}"…`
                  : onDemandStatus === "pending"
                  ? `Still searching for "${query}" in the background`
                  : onDemandStatus === "not_found"
                  ? `"${query}" isn't available`
                  : `No results for "${query}"`
                : hasActiveFilters
                ? "No titles match these filters"
                : "Nothing available yet"}
            </strong>
            <p>
              {onDemandStatus === "searching"
                ? "Searching live sources. This may take a moment…"
                : onDemandStatus === "pending"
                ? "This search is taking longer than usual. Results will appear here if found."
                : onDemandStatus === "not_found"
                ? "We searched our live sources but couldn't find this title. It may not be available yet."
                : query
                ? "Try clearing your search or switching between Movies and Series."
                : hasActiveFilters
                ? "Try changing or clearing the selected filters"
                : "New titles appear here once indexed"}
            </p>
            {onDemandStatus === "searching" && (
              <div className="m4u-on-demand-spinner" aria-label="Loading" />
            )}
            {query || hasActiveFilters ? (
              <button
                type="button"
                className="m4u-btn-secondary"
                onClick={query ? clearSearch : clearFilters}
              >
                {query ? "Reset search" : "Clear filters"}
              </button>
            ) : null}
          </div>
        )}

        {!loading && !error && catalog && (
          catalog.results.length > 0 || (query && tmdbSearchResults.length > 0)
        ) && (
          <>
            <div className="m4u-section-heading">
              <h2>
                {query
                  ? `Results for "${query}"`
                  : hasActiveFilters
                  ? "Filtered titles"
                  : type === "movie"
                  ? "Movies"
                  : type === "tv"
                  ? "TV Series"
                  : "Available in catalog"}
              </h2>
            </div>

            {/* On-demand banner — shown when fetching a title not yet in catalog */}
            {onDemandStatus === "searching" && (
              <div className="m4u-on-demand-banner">
                <div className="m4u-on-demand-spinner" aria-hidden="true" />
                <span>Looking for <b>"{onDemandTitle}"</b>…</span>
              </div>
            )}
            {onDemandStatus === "found" && (
              <div className="m4u-on-demand-banner is-found">
                <CheckCircle2 size={16} aria-hidden="true" />
                <span><b>"{onDemandTitle}"</b> has been added to the catalog.</span>
              </div>
            )}
            {onDemandStatus === "pending" && (
              <div className="m4u-on-demand-banner">
                <span>Live search is still running in the background. Results will appear here if found.</span>
              </div>
            )}

            <div
              className="m4u-grid is-centered"
              aria-label={catalog.results.length > 0 ? "Indexed media catalog" : "Search results"}
            >
              {catalog.results.map((item) => (
                <CatalogCard key={item.id} item={item} />
              ))}
              {/* TMDB results not yet indexed — shown as placeholders */}
              {query && tmdbSearchResults
                .filter((item) => !catalog.results.some((indexed) => indexed.tmdbId === item.id))
                .map((item) => (
                <TmdbPlaceholderCard key={`tmdb-${item.id}`} item={item} onSourcesFound={refreshIndexedMedia} onRequest={async () => {
                  const t = type || item.mediaType || "movie";
                  const y = item.releaseYear ? String(item.releaseYear) : "";
                  const response = await fetch(
                    `/api/on-demand?tmdbId=${item.id}&type=${t}&title=${encodeURIComponent(item.title)}&year=${y}`,
                  );
                  if (!response.ok) throw new Error(`Source search request failed (${response.status}).`);
                  const result = await response.json() as OnDemandSearchResponse;
                  if (result.status !== "searching" && result.status !== "found") {
                    throw new Error("Source search could not be started.");
                  }
                  return result;
                }} />
              ))}
            </div>

            {catalog.totalPages > 1 && (
              <nav className="m4u-pagination" aria-label="Catalog pagination">
                <button
                  type="button"
                  className="m4u-page-btn"
                  disabled={page <= 1}
                  onClick={() => setPage((value) => Math.max(1, value - 1))}
                >
                  <ChevronLeft size={15} aria-hidden="true" />
                  <span>Previous</span>
                </button>
                <span className="m4u-page-indicator">
                  Page {catalog.page} of {catalog.totalPages}
                </span>
                <button
                  type="button"
                  className="m4u-page-btn"
                  disabled={page >= catalog.totalPages}
                  onClick={() => setPage((value) => value + 1)}
                >
                  <span>Next</span>
                  <ChevronRight size={15} aria-hidden="true" />
                </button>
              </nav>
            )}
          </>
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
