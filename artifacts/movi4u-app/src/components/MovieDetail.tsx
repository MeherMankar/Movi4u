import { useEffect, useState } from "react";
import { useParams } from "wouter";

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

function imageUrl(path: string | null, size: "w342" | "w780") {
  return path ? `https://image.tmdb.org/t/p/${size}${path}` : "";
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
    ]).then(([detail, media]) => {
      setMovie(detail);
      setSourceCount(Array.isArray(media.sources) ? media.sources.length : 0);
      setError("");
    }).catch((cause) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Movie details unavailable.");
    }).finally(() => setLoading(false));

    fetch(`/api/watchlist/${encodeURIComponent(params.id)}`, { credentials: "include" })
      .then((response) => response.ok ? response.json() : { item: null })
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

  if (loading) return <main className="detail-shell"><div className="detail-loading" role="status">Loading movie…</div></main>;
  if (error || !movie) return <main className="detail-shell"><div className="detail-error" role="alert">{error || "Movie unavailable."}</div></main>;

  return (
    <main className="detail-shell">
      {movie.backdropPath && <div className="detail-backdrop" style={{ backgroundImage: `url(${imageUrl(movie.backdropPath, "w780")})` }} />}
      <section className="detail-content">
        {movie.posterPath && <img className="detail-poster" src={imageUrl(movie.posterPath, "w342")} alt={movie.title} />}
        <div className="detail-copy">
          <p className="detail-eyebrow">Movie</p>
          <h1>{movie.title}</h1>
          {movie.originalTitle !== movie.title && <p className="detail-original">{movie.originalTitle}</p>}
          <p className="detail-meta">
            {movie.releaseDate?.slice(0, 4)}{movie.runtime ? ` · ${movie.runtime} min` : ""}{movie.rating ? ` · TMDB ${movie.rating.toFixed(1)}` : ""}
          </p>
          {movie.genres.length > 0 && <p className="detail-genres">{movie.genres.join(" · ")}</p>}
          {movie.overview && <p className="detail-overview">{movie.overview}</p>}
          <div className="detail-actions">
            <button type="button" onClick={play} disabled={sourceCount === 0}>
              {sourceCount === 0 ? "No authorized source" : "Play"}
            </button>
            <button type="button" onClick={() => void toggleWatchlist()}>
              {watchlisted ? "Remove from My List" : "Add to My List"}
            </button>
            <a href={import.meta.env.BASE_URL}>Back</a>
          </div>
          {sourceCount !== null && <p className="detail-source-count">{sourceCount} authorized {sourceCount === 1 ? "source" : "sources"}</p>}
        </div>
      </section>
    </main>
  );
}
