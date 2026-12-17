import { useEffect, useState, type FormEvent } from "react";
import { Clapperboard, Search, Tv } from "lucide-react";
import LocalVideoPlayer from "./LocalVideoPlayer";
import ThemeToggle from "./ThemeToggle";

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

export default function DiscoverHome() {
  const [type, setType] = useState<CatalogType>("");
  const [term, setTerm] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [catalog, setCatalog] = useState<IndexedResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    async function loadCatalog() {
      setLoading(true);
      setError("");
      const params = new URLSearchParams({ page: String(page) });
      if (type) params.set("type", type);
      if (query) params.set("query", query);
      try {
        const response = await fetch(`/api/indexed-media?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Indexed media unavailable.");
        setCatalog(await response.json());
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
  }, [type, query, page]);

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage(1);
    setQuery(term.trim());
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

  return (
    <main className="discover-shell">
      <header className="discover-header">
        <a className="discover-brand" href={import.meta.env.BASE_URL} aria-label="Movi4u home">MOVI4U</a>
        <form className="discover-search" role="search" onSubmit={submitSearch}>
          <label className="visually-hidden" htmlFor="catalog-search">Search movies and series</label>
          <Search className="discover-search-icon" size={18} aria-hidden="true" />
          <input id="catalog-search" type="search" value={term} onChange={(event) => setTerm(event.target.value)} placeholder="Search movies and series" />
          {term && <button type="button" className="discover-search-clear" onClick={() => { setTerm(""); setQuery(""); setPage(1); }}>Clear</button>}
          <button type="submit" className="discover-search-submit">Search</button>
        </form>
        <LocalVideoPlayer />
        <ThemeToggle />
        <a className="discover-library-link" href={`${import.meta.env.BASE_URL}?library=1`}>My library</a>
      </header>

      <div className="discover-layout">
        <aside className="discover-sidebar" aria-label="Browse movies and series">
          <button className={`discover-side-link${type === "" ? " is-active" : ""}`} type="button" onClick={() => { setType(""); setPage(1); }} aria-pressed={type === ""}>
            <Clapperboard size={19} aria-hidden="true" /><span className="discover-side-text">All</span>
          </button>
          <button className={`discover-side-link${type === "movie" ? " is-active" : ""}`} type="button" onClick={() => { setType("movie"); setPage(1); }} aria-pressed={type === "movie"}>
            <Clapperboard size={19} aria-hidden="true" /><span className="discover-side-text">Movies</span>
          </button>
          <button className={`discover-side-link${type === "tv" ? " is-active" : ""}`} type="button" onClick={() => { setType("tv"); setPage(1); }} aria-pressed={type === "tv"}>
            <Tv size={19} aria-hidden="true" /><span className="discover-side-text">Series</span>
          </button>
        </aside>

        <section className="discover-content" aria-labelledby="discover-title">
          <div className="discover-intro">
            <p className="discover-eyebrow">Movi4u</p>
            <h1 id="discover-title">Movies and series</h1>
            <p>Browse available titles</p>
          </div>

          {error && <div className="discover-message is-error" role="alert"><strong>Indexed catalog unavailable</strong><p>{error}</p></div>}
          {loading && <div className="discover-grid" aria-busy="true">{Array.from({ length: 8 }, (_, index) => <div className="discover-card-skeleton" key={index} />)}</div>}

          {!loading && !error && catalog?.totalResults === 0 && (
            <div className="discover-message"><strong>Nothing available yet</strong><p>Check back soon for new titles.</p></div>
          )}

          {!loading && !error && catalog && catalog.results.length > 0 && (
            <>
              <div className="discover-results-heading">
                <h2>{query ? `Results for "${query}"` : "Available media"}</h2>
                <span>{catalog.totalResults} {catalog.totalResults === 1 ? "title" : "titles"}</span>
              </div>
              <div className="discover-grid" aria-label="Indexed media catalog">
                {catalog.results.map((item) => (
                  <article className="discover-card" key={item.id}>
                    <a className="discover-poster-link" href={playerUrl(item)} aria-label={`Watch ${item.title}`}>
                      <div className="discover-poster discover-poster-empty" role="img" aria-label={item.title}>
                        <span className="indexed-placeholder-label">{item.title}</span>
                      </div>
                    </a>
                    <div className="discover-card-copy">
                      <h3><a className="discover-title-link" href={playerUrl(item)}>{item.title}</a></h3>
                      <p className="discover-card-meta">{item.mediaType === "tv" ? "Series" : "Movie"}{item.releaseYear ? ` · ${item.releaseYear}` : ""}</p>
                      <p className="discover-card-genres">{item.sourceCount} {item.sourceCount === 1 ? "source" : "sources"}</p>
                      {item.overview && <p className="discover-card-overview">{item.overview}</p>}
                    </div>
                  </article>
                ))}
              </div>
              <div className="discover-pagination">
                <button type="button" disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>Previous</button>
                <span>Page {catalog.page} of {catalog.totalPages}</span>
                <button type="button" disabled={page >= catalog.totalPages} onClick={() => setPage((value) => value + 1)}>Next</button>
              </div>
            </>
          )}
        </section>
      </div>
    </main>
  );
}
