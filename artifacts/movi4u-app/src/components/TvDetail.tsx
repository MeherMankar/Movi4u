import { useEffect, useState } from "react";
import { Link, useParams } from "wouter";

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

export default function TvDetail() {
  const params = useParams<{ id: string }>();
  const [detail, setDetail] = useState<TvDetailData | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/tv-detail/${encodeURIComponent(params.id)}`, { signal: controller.signal })
      .then((response) => response.ok ? response.json() : Promise.reject(new Error("Series details unavailable.")))
      .then(setDetail)
      .catch((cause) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Series details unavailable.");
      });
    return () => controller.abort();
  }, [params.id]);

  if (error) return <main className="detail-shell"><div className="detail-error" role="alert">{error}</div></main>;
  if (!detail) return <main className="detail-shell"><div className="detail-loading" role="status">Loading series…</div></main>;

  return (
    <main className="detail-shell">
      {detail.backdropPath && <div className="detail-backdrop" style={{ backgroundImage: `url(https://image.tmdb.org/t/p/w780${detail.backdropPath})` }} />}
      <section className="detail-content">
        {detail.posterPath && <img className="detail-poster" src={`https://image.tmdb.org/t/p/w342${detail.posterPath}`} alt={detail.title} />}
        <div className="detail-copy">
          <p className="detail-eyebrow">TV Series</p>
          <h1>{detail.title}</h1>
          <p className="detail-meta">
            {detail.firstAirDate?.slice(0, 4)}{detail.rating ? ` · TMDB ${detail.rating.toFixed(1)}` : ""}
          </p>
          {detail.genres.length > 0 && <p className="detail-genres">{detail.genres.join(" · ")}</p>}
          {detail.overview && <p className="detail-overview">{detail.overview}</p>}
        </div>
      </section>
      <section className="season-grid" aria-label="Seasons">
        {detail.seasons.map((season) => (
          <Link key={season.seasonNumber} href={`/tv/${detail.id}/season/${season.seasonNumber}`} className="season-card">
            {season.posterPath
              ? <img src={`https://image.tmdb.org/t/p/w185${season.posterPath}`} alt="" />
              : <div className="season-card-empty">S{season.seasonNumber}</div>}
            <span>{season.name}</span>
            <small>{season.episodeCount} episodes</small>
          </Link>
        ))}
      </section>
    </main>
  );
}
