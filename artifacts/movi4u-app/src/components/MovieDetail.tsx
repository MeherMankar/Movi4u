import { useEffect, useState } from "react";
import { useParams } from "wouter";
import { ArrowLeft, Bookmark, Check, Clock, Globe, Play, Star } from "lucide-react";
import Navbar from "./Navbar";
import { PosterArt } from "./PosterArt";

interface MovieDetailData {
  id: number;
  title: string;
  originalTitle: string;
  posterPath: string | null;
  backdropPath: string | null;
  releaseDate: string;
  runtime: number | null;
  rating: number;
  genres: string[];
  language: string;
  overview: string;
  productionCountries: string[];
}

function csrfToken() {
  return document.cookie.split("; ").find((entry) => entry.startsWith("movi4u_csrf="))?.split("=")[1] || "";
}

export default function MovieDetail() {
  const params = useParams<{ id: string }>();
  const [movie, setMovie] = useState<MovieDetailData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [sourceCount, setSourceCount] = useState<number | null>(null);
  const [watchlisted, setWatchlisted] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    Promise.all([
      fetch(`/api/movie-detail/${encodeURIComponent(params.id)}`, { signal: controller.signal }).then((response) => {
        if (!response.ok) throw new Error("Movie details unavailable.");
        return response.json();
      }),
      fetch(`/api/media/by-tmdb/${encodeURIComponent(params.id)}/movie`, { signal: controller.signal }).then((response) =>
        response.ok ? response.json() : { sources: [] },
      ),
    ])
      .then(([detail, media]) => {
        setMovie(detail);
        setSourceCount(Array.isArray(media.sources) ? media.sources.length : 0);
        setError("");
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Movie details unavailable.");
      })
      .finally(() => setLoading(false));

    fetch(`/api/watchlist/${encodeURIComponent(params.id)}`, { credentials: "include" })
      .then((response) => (response.ok ? response.json() : { item: null }))
      .then((data) => setWatchlisted(Boolean(data.item)))
      .catch(() => setWatchlisted(false));
    return () => controller.abort();
  }, [params.id]);

  async function toggleWatchlist() {
    const csrf = csrfToken();
    const response = await fetch(`/api/watchlist${watchlisted ? `/${encodeURIComponent(params.id)}` : ""}`, {
      method: watchlisted ? "DELETE" : "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        ...(csrf ? { "X-CSRF-Token": csrf } : {}),
      },
      body: watchlisted ? undefined : JSON.stringify({ mediaId: params.id, mediaType: "movie" }),
    });
    if (response.ok) setWatchlisted((value) => !value);
  }

  function play() {
    if (!movie || sourceCount === 0) return;
    const query = new URLSearchParams({
      type: "movie",
      id: String(movie.id),
      title: movie.title,
      ...(movie.posterPath ? { poster: movie.posterPath } : {}),
      ...(movie.overview ? { overview: movie.overview } : {}),
      ...(movie.releaseDate ? { year: movie.releaseDate.slice(0, 4) } : {}),
    });
    window.location.assign(`${import.meta.env.BASE_URL}?${query.toString()}`);
  }

  return (
    <div className="m4u-page-shell">
      <Navbar activePage="detail" />

      {loading ? (
        <main className="detail-shell">
          <div className="detail-loading" role="status">
            <div className="cine-spinner" />
            <span>Loading movie…</span>
          </div>
        </main>
      ) : error || !movie ? (
        <main className="detail-shell">
          <div className="detail-error" role="alert">
            <p>{error || "Movie unavailable."}</p>
            <a className="m4u-btn-secondary" href={import.meta.env.BASE_URL}>
              <ArrowLeft size={15} aria-hidden="true" />
              <span>Back to Discover</span>
            </a>
          </div>
        </main>
      ) : (
        <main className="detail-shell">
          <div
            className={`detail-backdrop${movie.backdropPath ? "" : " is-ambient"}`}
            style={
              movie.backdropPath
                ? { backgroundImage: `url(https://image.tmdb.org/t/p/w1280${movie.backdropPath})` }
                : undefined
            }
            aria-hidden="true"
          />

          <div className="detail-container">
            <a className="detail-breadcrumb" href={import.meta.env.BASE_URL}>
              <ArrowLeft size={15} aria-hidden="true" />
              <span>Back to catalog</span>
            </a>

            <section className="detail-hero">
              <div className="detail-poster-frame">
                <PosterArt
                  title={movie.title}
                  mediaType="movie"
                  releaseYear={movie.releaseDate?.slice(0, 4)}
                  tmdbId={movie.id}
                  posterPath={movie.posterPath}
                  fetchRemote={false}
                />
              </div>

              <div className="detail-copy">
                <div className="detail-badges">
                  <span className="m4u-badge is-accent">Movie</span>
                  {movie.releaseDate ? (
                    <span className="m4u-badge">{movie.releaseDate.slice(0, 4)}</span>
                  ) : null}
                  {movie.runtime ? (
                    <span className="m4u-badge">
                      <Clock size={11} aria-hidden="true" />
                      {movie.runtime} min
                    </span>
                  ) : null}
                  {movie.rating ? (
                    <span className="m4u-badge is-rating">
                      <Star size={11} fill="currentColor" aria-hidden="true" />
                      TMDB {movie.rating.toFixed(1)}
                    </span>
                  ) : null}
                  {movie.language ? (
                    <span className="m4u-badge">
                      <Globe size={11} aria-hidden="true" />
                      {movie.language.toUpperCase()}
                    </span>
                  ) : null}
                </div>

                <h1>{movie.title}</h1>
                {movie.originalTitle !== movie.title && (
                  <p className="detail-original">{movie.originalTitle}</p>
                )}

                {movie.genres.length > 0 && (
                  <div className="detail-genre-chips">
                    {movie.genres.map((genre) => (
                      <span className="detail-genre-chip" key={genre}>
                        {genre}
                      </span>
                    ))}
                  </div>
                )}

                {movie.overview && <p className="detail-overview">{movie.overview}</p>}

                <div className="detail-actions">
                  <button
                    type="button"
                    className="m4u-btn-primary"
                    onClick={play}
                    disabled={sourceCount === 0}
                  >
                    <Play size={16} fill="currentColor" aria-hidden="true" />
                    <span>{sourceCount === 0 ? "No authorized source" : "Play"}</span>
                  </button>
                  <button
                    type="button"
                    className={`m4u-btn-secondary${watchlisted ? " is-saved" : ""}`}
                    onClick={() => void toggleWatchlist()}
                  >
                    {watchlisted ? (
                      <Check size={16} aria-hidden="true" />
                    ) : (
                      <Bookmark size={16} aria-hidden="true" />
                    )}
                    <span>{watchlisted ? "Remove from My List" : "Add to My List"}</span>
                  </button>
                  <a className="m4u-btn-ghost" href={import.meta.env.BASE_URL}>
                    Back
                  </a>
                </div>

                <div className="detail-footer-meta">
                  {sourceCount !== null && (
                    <span className="detail-source-count">
                      {sourceCount} authorized {sourceCount === 1 ? "source" : "sources"}
                    </span>
                  )}
                  {movie.productionCountries.length > 0 && (
                    <span className="detail-countries">
                      {movie.productionCountries.join(" · ")}
                    </span>
                  )}
                </div>
              </div>
            </section>
          </div>
        </main>
      )}
    </div>
  );
}
