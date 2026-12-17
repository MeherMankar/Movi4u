import { useEffect, useState, type FormEvent } from "react";
import {
  getCatalog,
  getCatalogGenres,
  type CatalogGenre,
  type CatalogResponse,
  type GetCatalogParams,
} from "@workspace/api-client-react";
import { Clapperboard, Clock3, Home, Search, Tv } from "lucide-react";
import LocalVideoPlayer from "./LocalVideoPlayer";
import ThemeToggle from "./ThemeToggle";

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
  return path ? `https://image.tmdb.org/t/p/w185${path}` : "";
}

function releaseYear(date: string): string {
  return /^\d{4}/.test(date) ? date.slice(0, 4) : "";
}

function playerUrl(item: { id: number; title: string; posterPath: string | null; releaseDate: string; overview: string }, type: CatalogType) {
  const params = new URLSearchParams({
    type,
    id: String(item.id),
    title: item.title,
  });
  if (item.posterPath) params.set("poster", item.posterPath);
  if (item.overview) params.set("overview", item.overview);
  const year = releaseYear(item.releaseDate);
  if (year) params.set("year", year);
  return `${import.meta.env.BASE_URL}?${params.toString()}`;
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
  const resultsTitle = query
    ? `Search results for "${query}"`
    : `${category === "latest" ? "Latest" : category === "popular" ? "Popular" : "Trending"} ${type === "movie" ? "movies" : "series"}`;

  return (
    <main className="discover-shell">
      <header className="discover-header">
        <a className="discover-brand" href={import.meta.env.BASE_URL} aria-label="Movi4u home">MOVI4U</a>
        <form className="discover-search" role="search" onSubmit={submitSearch}>
          <label className="visually-hidden" htmlFor="catalog-search">Search the catalog</label>
          <Search className="discover-search-icon" size={18} aria-hidden="true" />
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
        <ThemeToggle />
        <a className="discover-library-link" href={`${import.meta.env.BASE_URL}?library=1`}>My library</a>
      </header>

      <div className="discover-layout">
        <aside className="discover-sidebar" aria-label="Browse">
          <p className="visually-hidden">Browse</p>
          <button
            className={`discover-side-link${category === "trending" && !query ? " is-active" : ""}`}
            type="button"
            onClick={() => selectBrowseView("discover")}
            aria-label="Discover"
            aria-pressed={category === "trending" && !query}
            title="Discover"
          >
            <Home size={19} aria-hidden="true" />
            <span className="discover-side-text">Discover</span>
          </button>
          <button
            className={`discover-side-link${type === "movie" && category === "popular" && !query ? " is-active" : ""}`}
            type="button"
            onClick={() => selectBrowseView("movies")}
            aria-label="Movies"
            aria-pressed={type === "movie" && category === "popular" && !query}
            title="Movies"
          >
            <Clapperboard size={19} aria-hidden="true" />
            <span className="discover-side-text">Movies</span>
          </button>
          <button
            className={`discover-side-link${type === "tv" && category === "popular" && !query ? " is-active" : ""}`}
            type="button"
            onClick={() => selectBrowseView("series")}
            aria-label="Series"
            aria-pressed={type === "tv" && category === "popular" && !query}
            title="Series"
          >
            <Tv size={19} aria-hidden="true" />
            <span className="discover-side-text">Series</span>
          </button>
          <button
            className={`discover-side-link${category === "latest" && !query ? " is-active" : ""}`}
            type="button"
            onClick={() => selectBrowseView("latest")}
            aria-label="Latest"
            aria-pressed={category === "latest" && !query}
            title="Latest"
          >
            <Clock3 size={19} aria-hidden="true" />
            <span className="discover-side-text">Latest</span>
          </button>
        </aside>

        <section className="discover-content" aria-labelledby="discover-title">
          <div className="discover-intro">
            <p className="discover-eyebrow">Movi4u</p>
            <h1 id="discover-title">Discover movies and series</h1>
            <p>Browse by type, popularity, genre, or language</p>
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
            <div className="discover-grid" aria-label="Loading catalog" aria-busy="true">
              {Array.from({ length: 8 }, (_, index) => <div className="discover-card-skeleton" key={index} />)}
            </div>
          )}

          {!loading && !error && catalog?.results.length === 0 && (
            <div className="discover-message">
              <strong>No titles found</strong>
              <p>Try a different search or remove one of the filters.</p>
            </div>
          )}

          {!loading && !error && catalog && catalog.results.length > 0 && (
            <div className="discover-grid" aria-label={type === "movie" ? "Movie catalog" : "Series catalog"}>
              {catalog.results.map((item) => {
                const poster = posterSource(item.posterPath);
                return (
                  <article className="discover-card" key={item.id}>
                    <a
                      className="discover-poster-link"
                      href={playerUrl(item, type)}
                      aria-label={`Watch ${item.title}${item.voteAverage > 0 ? `, rating ${item.voteAverage.toFixed(1)}` : ""}`}
                    >
                      {poster
                        ? <img className="discover-poster" src={poster} alt="" loading="lazy" />
                        : <span className="discover-poster discover-poster-empty">{item.title}</span>}
                      {item.voteAverage > 0 && (
                        <span className="discover-poster-rating" aria-hidden="true">TMDB {item.voteAverage.toFixed(1)}</span>
                      )}
                      {item.originalLanguage && (
                        <span className="discover-poster-language" aria-hidden="true">{item.originalLanguage.toUpperCase()}</span>
                      )}
                    </a>
                    <div className="discover-card-copy">
                      <h3>
                        <a className="discover-title-link" href={playerUrl(item, type)}>
                          {item.title}
                        </a>
                      </h3>
                      <p className="discover-card-meta">
                        {releaseYear(item.releaseDate) || "Year unavailable"}
                        {item.originalLanguage ? ` · ${item.originalLanguage.toUpperCase()}` : ""}
                      </p>
                      {item.genreIds.length > 0 && (
                        <p className="discover-card-genres">
                          {item.genreIds.slice(0, 3).map((id) => genreNames.get(id)).filter(Boolean).join(" · ")}
                        </p>
                      )}
                      {item.overview && <p className="discover-card-overview">{item.overview}</p>}
                    </div>
                  </article>
                );
              })}
            </div>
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
        <span>Movi4u does not host or provide media streams from this catalog.</span>
      </footer>
    </main>
  );
}
