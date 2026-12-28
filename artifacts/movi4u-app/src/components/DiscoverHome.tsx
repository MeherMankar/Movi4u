import { useEffect, useState, type FormEvent } from "react";
import { Link } from "wouter";
import { CheckCircle2, ChevronLeft, ChevronRight, Clapperboard, Film, Info, Play, SlidersHorizontal, Star, Tv, X } from "lucide-react";
import Navbar from "./Navbar";
import { PosterArt, useTmdbPreviewMeta } from "./PosterArt";

type CatalogType = "" | "movie" | "tv";

interface IndexedMedia {
  id: string;
  tmdbId: number | null;
  mediaType: "movie" | "tv";
  title: string;
  releaseYear: number | null;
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
    <section className="m4u-spotlight" aria-label="Featured title">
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
          <div className="m4u-spotlight-badges">
            <span className="m4u-badge is-accent">Featured</span>
            <span className="m4u-badge">
              {item.mediaType === "tv" ? "Series" : "Movie"}
            </span>
            {item.releaseYear ? <span className="m4u-badge is-mono">{item.releaseYear}</span> : null}
            {meta?.rating ? (
              <span className="m4u-badge is-rating is-mono">
                <Star size={12} strokeWidth={1.5} fill="currentColor" aria-hidden="true" />
                {meta.rating.toFixed(1)}
              </span>
            ) : null}
            <span className="m4u-badge is-mono">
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
          />
        </a>

        <div className="m4u-card-overlay" aria-hidden="true">
          <a className="m4u-card-play-fab" href={watchUrl} tabIndex={-1} aria-label={`Play ${item.title}`}>
            <Play size={18} fill="currentColor" />
          </a>
        </div>

        <span className="m4u-card-source-pill">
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
        {item.overview ? <p className="m4u-card-overview">{item.overview}</p> : null}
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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [onDemandStatus, setOnDemandStatus] = useState<"idle" | "searching" | "found" | "not_found">("idle");
  const [onDemandTitle, setOnDemandTitle] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    async function loadCatalog() {
      setLoading(true);
      setError("");
      setOnDemandStatus("idle");
      const params = new URLSearchParams({ page: String(page), limit: "35" });
      if (type) params.set("type", type);
      if (query) params.set("query", query);
      if (filters.quality) params.set("quality", filters.quality);
      if (filters.language) params.set("language", filters.language);
      if (filters.year) params.set("year", filters.year);
      if (filters.season) params.set("season", filters.season);
      if (filters.episode) params.set("episode", filters.episode);
      if (filters.tag) params.set("tag", filters.tag);
      try {
        const response = await fetch(`/api/indexed-media?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Indexed media unavailable.");
        const data = await response.json() as IndexedResponse;
        setCatalog(data);

        // On-demand fetch: fire when catalog results don't cover the full scope
        // of the query. This handles:
        //   1. Zero catalog results — obvious miss
        //   2. Partial results — e.g. "avengers" finds only the 2026 film but
        //      the 2012/2015/2018/2019 films haven't been ingested yet
        if (query && page === 1 && !controller.signal.aborted) {
          const qWords = query.toLowerCase().split(/\s+/).filter(w => w.length > 2);
          const matchingResults = (data.results ?? []).filter(item => {
            const t = item.title.toLowerCase();
            return qWords.length > 0 && qWords.filter(w => t.includes(w)).length / qWords.length >= 0.6;
          });
          const catalogHasMatch = matchingResults.length > 0;
          // Also trigger enrichment when results look incomplete:
          // - Short query (1-2 words) that could be a franchise: always enrich
          // - Catalog has results but fewer than 3 for a broad query
          const looksIncomplete = qWords.length <= 2 && matchingResults.length < 3;
          const shouldEnrich = !catalogHasMatch || looksIncomplete;

          if (shouldEnrich) {
            setOnDemandStatus("searching");
            setOnDemandTitle(query);
            try {
              // Run TMDB on-demand path AND FZBypassBot direct search in parallel.
              // Use whichever finds sources first.
              const resolvedMediaType = type || "movie";
              const yearParam = filters.year ? `&year=${filters.year}` : "";

              // Path A: TMDB → tmdbId → /on-demand for ALL matching results (not just the first)
              // This handles franchise searches like "avengers" — enqueue each film separately
              const tmdbPath = (async () => {
                const tmdbRes = await fetch(
                  `/api/catalog?query=${encodeURIComponent(query)}&type=${resolvedMediaType}&page=1`,
                  { signal: controller.signal },
                );
                if (!tmdbRes.ok) return null;
                const tmdbData = await tmdbRes.json() as { results?: Array<{ id: number; title?: string; name?: string; releaseDate?: string }> };
                let hits = tmdbData.results ?? [];
                if (hits.length === 0 && !type) {
                  const tvRes = await fetch(
                    `/api/catalog?query=${encodeURIComponent(query)}&type=tv&page=1`,
                    { signal: controller.signal },
                  );
                  if (tvRes.ok) {
                    const tvData = await tvRes.json() as { results?: Array<{ id: number; title?: string; name?: string; releaseDate?: string }> };
                    hits = tvData.results ?? [];
                  }
                }
                if (!hits.length) return null;
                // Filter to hits not already in catalog
                const catalogIds = new Set((data.results ?? []).map(r => r.tmdbId));
                const missing = hits.filter(h => h.id && !catalogIds.has(h.id)).slice(0, 8);
                if (!missing.length) return null;
                // Fire on-demand for all missing results in parallel (fire-and-forget)
                let anyFound = false;
                await Promise.allSettled(missing.map(async (hit) => {
                  if (controller.signal.aborted) return;
                  const resolvedType = type || (hit.name && !hit.title ? "tv" : "movie");
                  const year = hit.releaseDate?.slice(0, 4) ?? "";
                  const hitTitle = hit.title ?? hit.name ?? query;
                  // Fire /api/on-demand (existing)
                  const onDemandRes = await fetch(
                    `/api/on-demand?tmdbId=${hit.id}&type=${resolvedType}&title=${encodeURIComponent(hitTitle)}&year=${year}`,
                    { signal: controller.signal },
                  );
                  const odData = await onDemandRes.json() as { status: string };
                  if (odData.status === "found") anyFound = true;
                  // Also fire /api/fzsearch (new — runs the full runSearchJob with inline scrapers)
                  void fetch(
                    `/api/fzsearch?query=${encodeURIComponent(hitTitle)}&year=${year}&type=${resolvedType}`,
                    { signal: controller.signal },
                  ).catch(() => {});
                }));
                return anyFound ? "found" : null;
              })();

              // Path B: VexoraBypassBot /search direct — fires immediately,
              // then polls indexed-media until results appear (background job).
              const fzPath = (async () => {
                const fzRes = await fetch(
                  `/api/fzsearch?query=${encodeURIComponent(query)}&type=${resolvedMediaType}${yearParam}`,
                  { signal: controller.signal },
                );
                if (!fzRes.ok) return null;
                const fzData = await fzRes.json() as { status: string };
                if (fzData.status === "not_configured") return null;

                // Poll indexed-media every 4s for up to 120s while the background job runs.
                // Keep polling for a few extra rounds after the first match so parallel
                // ingest jobs for other films in the same franchise finish too.
                let matchCount = 0;
                let lastMatchTotal = 0;
                let stableRounds = 0;
                for (let attempt = 0; attempt < 30; attempt++) {
                  await new Promise<void>(resolve => setTimeout(resolve, 4000));
                  if (controller.signal.aborted) return null;
                  const pollRes = await fetch(`/api/indexed-media?${params.toString()}`, { signal: controller.signal });
                  if (!pollRes.ok) continue;
                  const pollData = await pollRes.json() as IndexedResponse;
                  const qWords = query.toLowerCase().split(/\s+/).filter(w => w.length > 2);
                  const matchingCount = (pollData.results ?? []).filter(item => {
                    const t = item.title.toLowerCase();
                    return qWords.length > 0 && qWords.filter(w => t.includes(w)).length / qWords.length >= 0.6;
                  }).length;
                  if (matchingCount > 0) {
                    // Found at least one match — update the UI immediately
                    setCatalog(pollData);
                    matchCount = matchingCount;
                    // Keep polling until count stabilises (no new films added for 2 consecutive rounds)
                    if (matchingCount === lastMatchTotal) {
                      stableRounds++;
                      if (stableRounds >= 2) return "found";
                    } else {
                      stableRounds = 0;
                      lastMatchTotal = matchingCount;
                    }
                  }
                }
                return matchCount > 0 ? "found" : null;
              })();

              // Wait for both; show found if either succeeds
              const [tmdbResult, fzResult] = await Promise.all([
                tmdbPath.catch(() => null),
                fzPath.catch(() => null),
              ]);

              if (tmdbResult === "found" || fzResult === "found") {
                setOnDemandStatus("found");
                // Do a final refresh after a short delay to catch any late-finishing jobs
                if (!controller.signal.aborted) {
                  await new Promise<void>(resolve => setTimeout(resolve, 3000));
                  if (!controller.signal.aborted) {
                    const refreshRes = await fetch(`/api/indexed-media?${params.toString()}`, { signal: controller.signal });
                    if (refreshRes.ok) setCatalog(await refreshRes.json());
                  }
                  // One more refresh 8s later for slow ingest jobs
                  await new Promise<void>(resolve => setTimeout(resolve, 8000));
                  if (!controller.signal.aborted) {
                    const refreshRes2 = await fetch(`/api/indexed-media?${params.toString()}`, { signal: controller.signal });
                    if (refreshRes2.ok) setCatalog(await refreshRes2.json());
                  }
                }
              } else {
                setOnDemandStatus("not_found");
              }
            } catch {
              if (!controller.signal.aborted) setOnDemandStatus("not_found");
            }
          }
        }
      } catch (cause) {
        if (!controller.signal.aborted) {
          setCatalog(null);
          setError(cause instanceof Error ? cause.message : "Indexed media unavailable.");
        }
      } finally {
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
            <p className="m4u-eyebrow">Screening room</p>
            <h1 id="discover-title">Movies and series</h1>
            <p className="m4u-subtitle">
              Stream from your indexed catalog or open a local video file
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
          </div>
        </section>

        <form className="m4u-catalog-filters" aria-label="Additional catalog filters" onSubmit={applyFilters}>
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

        {!loading && !error && catalog?.totalResults === 0 && (
          <div className="m4u-status-card">
            <strong>
              {query
                ? onDemandStatus === "searching"
                  ? `Looking for "${query}"…`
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

        {!loading && !error && catalog && catalog.results.length > 0 && (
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

            <div className="m4u-grid is-centered" aria-label="Indexed media catalog">
              {catalog.results.map((item) => (
                <CatalogCard key={item.id} item={item} />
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
