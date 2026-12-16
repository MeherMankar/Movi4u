import { useEffect, useState, type FormEvent } from "react";
import {
  getCatalog,
  getCatalogGenres,
  type CatalogGenre,
  type CatalogItem,
  type CatalogResponse,
  type GetCatalogParams,
} from "@workspace/api-client-react";
import LocalVideoPlayer from "./LocalVideoPlayer";

type CatalogType = "movie" | "tv";
type CatalogCategory = "trending" | "popular" | "latest";

const languageOptions = [
  { code: "en", label: "English" },
  { code: "hi", label: "Hindi" },
  { code: "ta", label: "Tamil" },
  { code: "te", label: "Telugu" },
  { code: "ko", label: "Korean" },
];

const categories: { id: CatalogCategory; label: string }[] = [
  { id: "trending", label: "Trending" },
  { id: "popular", label: "Popular" },
  { id: "latest", label: "Latest" },
];

function posterSource(path: string | null): string {
  return path ? `https://image.tmdb.org/t/p/w500${path}` : "";
}

function releaseYear(date: string): string {
  return /^\d{4}/.test(date) ? date.slice(0, 4) : "";
}

export default function DiscoverHome() {
  const [type, setType] = useState<CatalogType>("movie");
  const [category, setCategory] = useState<CatalogCategory>("trending");
  const [term, setTerm] = useState("");
  const [query, setQuery] = useState("");
  const [language, setLanguage] = useState("");
  const [genreId, setGenreId] = useState("");
  const [page, setPage] = useState(1);
  const [catalog, setCatalog] = useState<CatalogResponse | null>(null);
  const [genres, setGenres] = useState<CatalogGenre[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [genreError, setGenreError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    getCatalogGenres({ type }, { signal: controller.signal })
      .then((payload) => {
        if (active) {
          setGenres(payload.genres ?? []);
          setGenreError("");
        }
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        if (active) {
          setGenres([]);
          setGenreError(cause instanceof Error ? cause.message : "Could not load genres.");
        }
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [type]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    async function loadCatalog() {
      setLoading(true);
      setError("");

      const params: GetCatalogParams = {
        type,
        category,
        page,
      };
      if (query) {
        params.query = query;
      } else {
        if (language) params.language = language;
        if (genreId) params.genreId = Number(genreId);
      }

      try {
        const payload: CatalogResponse = await getCatalog(params, { signal: controller.signal });
        if (active) setCatalog(payload);
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (active) {
          setCatalog(null);
          setError(cause instanceof Error ? cause.message : "Could not load the catalog.");
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    void loadCatalog();
    return () => {
      active = false;
      controller.abort();
    };
  }, [type, category, query, language, genreId, page]);

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage(1);
    setQuery(term.trim());
    setLanguage("");
    setGenreId("");
  }

  function clearSearch() {
    setTerm("");
    setQuery("");
    setPage(1);
  }

  function changeType(nextType: CatalogType) {
    setType(nextType);
    setGenreId("");
    setPage(1);
  }

  function changeCategory(nextCategory: CatalogCategory) {
    setCategory(nextCategory);
    setPage(1);
  }

  function selectBrowseView(view: "discover" | "movies" | "series" | "latest") {
    setTerm("");
    setQuery("");
    setPage(1);
    if (view === "discover") {
      setType("movie");
      setCategory("trending");
      setLanguage("");
      setGenreId("");
    } else if (view === "movies") {
      setType("movie");
      setCategory("popular");
    } else if (view === "series") {
      setType("tv");
      setCategory("popular");
    } else {
      setCategory("latest");
    }
  }

  const resultStart = catalog && catalog.totalResults > 0 ? (page - 1) * 20 + 1 : 0;
  const resultEnd = catalog ? Math.min((page - 1) * 20 + catalog.results.length, catalog.totalResults) : 0;
  const genreNames = new Map(genres.map((genre) => [genre.id, genre.name]));
  const featuredItem = catalog?.results[0];
  const featuredLabel = query ? "Top search result" : "Top result";
  const resultsTitle = query
    ? `Search results for "${query}"`
    : `${category === "latest" ? "Latest" : category === "popular" ? "Popular" : "Trending"} ${type === "movie" ? "movies" : "series"}`;

  return (
    <main className="discover-shell">
      <header className="discover-header">
        <a className="discover-brand" href={import.meta.env.BASE_URL} aria-label="Mov4u home">MOV4U</a>
        <form className="discover-search" role="search" onSubmit={submitSearch}>
          <label className="visually-hidden" htmlFor="catalog-search">Search the catalog</label>
          <input
            id="catalog-search"
            type="search"
            value={term}
            onChange={(event) => setTerm(event.target.value)}
            placeholder="Search"
          />
          {term && (
            <button type="button" className="discover-search-clear" onClick={clearSearch} aria-label="Clear search">
              Clear
            </button>
          )}
          <button type="submit" className="discover-search-submit">Search</button>
        </form>
        <LocalVideoPlayer />
        <a className="discover-library-link" href={`${import.meta.env.BASE_URL}?library=1`}>My library</a>
      </header>

      <div className="discover-layout">
        <aside className="discover-sidebar" aria-label="Browse">
          <p className="discover-side-label">Browse</p>
          <button className={`discover-side-link${category === "trending" && !query ? " is-active" : ""}`} type="button" onClick={() => selectBrowseView("discover")} aria-current={category === "trending" && !query ? "page" : undefined}>Discover</button>
          <button className={`discover-side-link${type === "movie" && category === "popular" && !query ? " is-active" : ""}`} type="button" onClick={() => selectBrowseView("movies")}>Movies</button>
          <button className={`discover-side-link${type === "tv" && category === "popular" && !query ? " is-active" : ""}`} type="button" onClick={() => selectBrowseView("series")}>Series</button>
          <button className={`discover-side-link${category === "latest" && !query ? " is-active" : ""}`} type="button" onClick={() => selectBrowseView("latest")}>Latest</button>
          <div className="discover-sidebar-note">
            Browse title information from TMDB. Mov4u does not host or provide media streams from this catalog.
          </div>
        </aside>

        <section className="discover-content" aria-labelledby="discover-title">
          <div className="discover-intro">
            <p className="discover-eyebrow">Mov4u catalog</p>
            <h1 id="discover-title">Browse movies and series</h1>
            <p>Choose a release, popularity, language, or genre filter.</p>
          </div>

          <div className="discover-filters">
            <div className="discover-filter-row">
              <div className="discover-segment" role="group" aria-label="Media type">
                <button type="button" className={type === "movie" ? "is-active" : ""} onClick={() => changeType("movie")} aria-pressed={type === "movie"}>Movies</button>
                <button type="button" className={type === "tv" ? "is-active" : ""} onClick={() => changeType("tv")} aria-pressed={type === "tv"}>Series</button>
              </div>
              <div className="discover-category-tabs" role="group" aria-label="Catalog category">
                {categories.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={category === item.id && !query ? "is-active" : ""}
                    onClick={() => changeCategory(item.id)}
                    aria-pressed={category === item.id && !query}
                    disabled={Boolean(query)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <label className="discover-genre-select">
                <span>Genre</span>
                <select
                  value={genreId}
                  onChange={(event) => {
                    setGenreId(event.target.value);
                    setPage(1);
                  }}
                  disabled={Boolean(query) || Boolean(genreError)}
                >
                  <option value="">All genres</option>
                  {genres.map((genre) => <option key={genre.id} value={genre.id}>{genre.name}</option>)}
                </select>
              </label>
            </div>

            <div className="discover-language-row" role="group" aria-label="Original language">
              <span className="discover-filter-label">Language</span>
              <button type="button" className={!language ? "is-active" : ""} onClick={() => { setLanguage(""); setPage(1); }} aria-pressed={!language} disabled={Boolean(query)}>All</button>
              {languageOptions.map((option) => (
                <button
                  key={option.code}
                  type="button"
                  className={language === option.code ? "is-active" : ""}
                  onClick={() => { setLanguage(option.code); setPage(1); }}
                  aria-pressed={language === option.code}
                  disabled={Boolean(query)}
                >
                  {option.label}
                </button>
              ))}
              {query && <span className="discover-filter-hint">Clear search to use filters</span>}
            </div>
            {genreError && <p className="discover-filter-error" role="status">Genre options are unavailable right now.</p>}
          </div>

          <div className="discover-results-heading">
            <h2>{resultsTitle}</h2>
            <span>{catalog ? `${resultStart}–${resultEnd} of ${catalog.totalResults.toLocaleString()}` : ""}</span>
          </div>

          {error && (
            <div className="discover-message is-error" role="alert">
              <strong>Catalog unavailable</strong>
              <p>{error}</p>
              <p>
                {error.toLowerCase().includes("tmdb_api_key")
                  ? <>Set <code>TMDB_API_KEY</code> on the API server to enable catalog browsing.</>
                  : "Check that the API server is running and that TMDB_API_KEY is configured."}
              </p>
            </div>
          )}

          {loading && (
            <div aria-label="Loading catalog" aria-busy="true">
              <div className="discover-feature-skeleton" />
              <div className="discover-grid">
                {Array.from({ length: 6 }, (_, index) => <div className="discover-card-skeleton" key={index} />)}
              </div>
            </div>
          )}

          {!loading && !error && catalog?.results.length === 0 && (
            <div className="discover-message">
              <strong>No titles found</strong>
              <p>Try a different search or remove one of the filters.</p>
            </div>
          )}

          {!loading && !error && catalog && catalog.results.length > 0 && (
            <>
              {featuredItem && (
                <article className="discover-feature" aria-label={featuredLabel}>
                  <a
                    className="discover-feature-poster"
                    href={`https://www.themoviedb.org/${type}/${featuredItem.id}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`View ${featuredItem.title} on TMDB`}
                  >
                    {featuredItem.posterPath
                      ? <img src={posterSource(featuredItem.posterPath)} alt="" />
                      : <span className="discover-feature-poster-empty"><span>{featuredItem.title}</span><small>{releaseYear(featuredItem.releaseDate)}</small></span>}
                  </a>
                  <div className="discover-feature-copy">
                    <p className="discover-feature-label">{featuredLabel}</p>
                    <h3>{featuredItem.title}</h3>
                    <p className="discover-feature-meta">
                      {releaseYear(featuredItem.releaseDate) || "Year unavailable"}
                      {featuredItem.originalLanguage ? ` · ${featuredItem.originalLanguage.toUpperCase()}` : ""}
                      {featuredItem.voteAverage > 0 ? ` · TMDB ${featuredItem.voteAverage.toFixed(1)}` : ""}
                    </p>
                    {featuredItem.genreIds.length > 0 && (
                      <p className="discover-feature-genres">
                        {featuredItem.genreIds.map((id) => genreNames.get(id)).filter(Boolean).join(" · ")}
                      </p>
                    )}
                    {featuredItem.overview && <p className="discover-feature-overview">{featuredItem.overview}</p>}
                    <a className="discover-feature-link" href={`https://www.themoviedb.org/${type}/${featuredItem.id}`} target="_blank" rel="noopener noreferrer">
                      View title on TMDB
                    </a>
                  </div>
                </article>
              )}
              {catalog.results.length > 1 && (
                <>
                  <div className="discover-results-heading discover-more-heading">
                    <h2>{query ? "More results" : "More to browse"}</h2>
                  </div>
                  <div className="discover-grid" aria-label={type === "movie" ? "Movie catalog" : "Series catalog"}>
                    {catalog.results.slice(1).map((item) => {
                      const poster = posterSource(item.posterPath);
                      return (
                        <article className="discover-card" key={item.id}>
                          <a
                            className="discover-poster-link"
                            href={`https://www.themoviedb.org/${type}/${item.id}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`View ${item.title} on TMDB`}
                          >
                            {poster
                              ? <img className="discover-poster" src={poster} alt="" loading="lazy" />
                              : <span className="discover-poster discover-poster-empty"><span>{item.title}</span><small>{releaseYear(item.releaseDate)}</small></span>}
                          </a>
                          <div className="discover-card-copy">
                            <h3>{item.title}</h3>
                            <p className="discover-card-meta">
                              {releaseYear(item.releaseDate) || "Year unavailable"}
                              {item.originalLanguage ? ` / ${item.originalLanguage.toUpperCase()}` : ""}
                              {item.voteAverage > 0 ? ` / TMDB ${item.voteAverage.toFixed(1)}` : ""}
                            </p>
                            {item.overview && <p className="discover-card-overview">{item.overview}</p>}
                            {item.genreIds.length > 0 && (
                              <p className="discover-card-genres">
                                {item.genreIds.slice(0, 2).map((id) => genreNames.get(id)).filter(Boolean).join(" · ")}
                              </p>
                            )}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </>
              )}
            </>
          )}

          {!loading && !error && catalog && catalog.totalPages > 1 && (
            <nav className="discover-pagination" aria-label="Catalog pages">
              <button type="button" onClick={() => setPage((current) => Math.max(1, current - 1))} disabled={page <= 1}>Previous</button>
              <span>Page {page} of {catalog.totalPages}</span>
              <button type="button" onClick={() => setPage((current) => Math.min(catalog.totalPages, current + 1))} disabled={page >= catalog.totalPages}>Next</button>
            </nav>
          )}
        </section>
      </div>

      <footer className="discover-footer">
        <span>Metadata and poster images provided by TMDB.</span>
        <span>This product uses the TMDB API but is not endorsed or certified by TMDB.</span>
      </footer>
    </main>
  );
}
