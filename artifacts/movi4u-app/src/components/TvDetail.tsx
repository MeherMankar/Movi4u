import { useEffect, useState } from "react";
import { Link, useParams } from "wouter";
import { ArrowLeft, Bookmark, Check, Layers, Play, Star } from "lucide-react";
import Navbar from "./Navbar";
import { PosterArt } from "./PosterArt";

interface TvSeason {
  seasonNumber: number;
  name: string;
  episodeCount: number;
  posterPath: string | null;
}

interface TvDetailData {
  id: number;
  title: string;
  originalTitle: string;
  posterPath: string | null;
  backdropPath: string | null;
  firstAirDate: string;
  rating: number;
  genres: string[];
  language: string;
  overview: string;
  numberOfSeasons: number;
  seasons: TvSeason[];
}

function csrfToken() {
  return document.cookie.split("; ").find((entry) => entry.startsWith("movi4u_csrf="))?.split("=")[1] || "";
}

export default function TvDetail() {
  const params = useParams<{ id: string }>();
  const [detail, setDetail] = useState<TvDetailData | null>(null);
  const [error, setError] = useState("");
  const [watchlisted, setWatchlisted] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/tv-detail/${encodeURIComponent(params.id)}`, { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error("Series details unavailable."))))
      .then(setDetail)
      .catch((cause) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Series details unavailable.");
      });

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
      body: watchlisted ? undefined : JSON.stringify({ mediaId: params.id, mediaType: "tv" }),
    });
    if (response.ok) setWatchlisted((value) => !value);
  }

  return (
    <div className="m4u-page-shell">
      <Navbar activePage="detail" />

      {error ? (
        <main className="detail-shell">
          <div className="detail-error" role="alert">
            <p>{error}</p>
            <a className="m4u-btn-secondary" href={import.meta.env.BASE_URL}>
              <ArrowLeft size={16} strokeWidth={1.5} aria-hidden="true" />
              <span>Back to catalog</span>
            </a>
          </div>
        </main>
      ) : !detail ? (
        <main className="detail-shell">
          <div className="detail-loading" role="status">
            <div className="cine-spinner" />
            <span>Loading series…</span>
          </div>
        </main>
      ) : (
        <main className="detail-shell">
          <div
            className={`detail-backdrop${detail.backdropPath ? "" : " is-ambient"}`}
            style={
              detail.backdropPath
                ? { backgroundImage: `url(https://image.tmdb.org/t/p/w1280${detail.backdropPath})` }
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
                  title={detail.title}
                  mediaType="tv"
                  releaseYear={detail.firstAirDate?.slice(0, 4)}
                  tmdbId={detail.id}
                  posterPath={detail.posterPath}
                  fetchRemote={false}
                />
              </div>

              <div className="detail-copy">
                <div className="detail-badges">
                  <span className="m4u-badge is-accent">TV Series</span>
                  {detail.firstAirDate ? (
                    <span className="m4u-badge">{detail.firstAirDate.slice(0, 4)}</span>
                  ) : null}
                  {detail.numberOfSeasons ? (
                    <span className="m4u-badge">
                      <Layers size={11} aria-hidden="true" />
                      {detail.numberOfSeasons} {detail.numberOfSeasons === 1 ? "season" : "seasons"}
                    </span>
                  ) : null}
                  {detail.rating ? (
                    <span className="m4u-badge is-rating">
                      <Star size={11} fill="currentColor" aria-hidden="true" />
                      TMDB {detail.rating.toFixed(1)}
                    </span>
                  ) : null}
                </div>

                <h1>{detail.title}</h1>
                {detail.originalTitle !== detail.title && (
                  <p className="detail-original">{detail.originalTitle}</p>
                )}

                {detail.genres.length > 0 && (
                  <div className="detail-genre-chips">
                    {detail.genres.map((genre) => (
                      <span className="detail-genre-chip" key={genre}>
                        {genre}
                      </span>
                    ))}
                  </div>
                )}

                {detail.overview && <p className="detail-overview">{detail.overview}</p>}

                <div className="detail-actions">
                  {detail.seasons.length > 0 && (
                    <Link
                      href={`/tv/${detail.id}/season/${detail.seasons[0].seasonNumber}`}
                      className="m4u-btn-primary"
                    >
                      <Play size={15} fill="currentColor" aria-hidden="true" />
                      <span>Browse Season {detail.seasons[0].seasonNumber}</span>
                    </Link>
                  )}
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
                </div>
              </div>
            </section>

            <section className="detail-seasons-section" aria-label="Seasons">
              <div className="m4u-section-heading">
                <h2>Seasons</h2>
              </div>
              <div className="season-grid">
                {detail.seasons.map((season) => (
                  <Link
                    key={season.seasonNumber}
                    href={`/tv/${detail.id}/season/${season.seasonNumber}`}
                    className="season-card"
                  >
                    <div className="season-card-media">
                      {season.posterPath ? (
                        <img src={`https://image.tmdb.org/t/p/w342${season.posterPath}`} alt={season.name} />
                      ) : (
                        <div className="season-card-empty">S{season.seasonNumber}</div>
                      )}
                    </div>
                    <div className="season-card-copy">
                      <strong>{season.name}</strong>
                      <small>
                        {season.episodeCount} {season.episodeCount === 1 ? "episode" : "episodes"}
                      </small>
                    </div>
                  </Link>
                ))}
              </div>
            </section>
          </div>
        </main>
      )}
    </div>
  );
}
