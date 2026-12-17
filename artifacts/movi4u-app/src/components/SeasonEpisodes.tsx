import { useEffect, useState } from "react";
import { Link, useParams } from "wouter";

interface Episode {
  episode_number: number;
  name: string;
  overview: string;
  still_path: string | null;
  runtime: number | null;
  air_date: string | null;
}

export default function SeasonEpisodes() {
  const params = useParams<{ id: string; seasonNumber: string }>();
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ tmdbId: params.id, season: params.seasonNumber });
    fetch(`/api/season-episodes?${query.toString()}`, { signal: controller.signal })
      .then((response) => response.ok ? response.json() : Promise.reject(new Error("Episodes unavailable.")))
      .then((data) => setEpisodes(data.episodes || []))
      .catch((cause) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Episodes unavailable.");
      });
    return () => controller.abort();
  }, [params.id, params.seasonNumber]);

  if (error) return <main className="detail-shell"><div className="detail-error" role="alert">{error}</div></main>;
  return (
    <main className="detail-shell episode-shell">
      <Link href={`/tv/${params.id}`} className="detail-back">Back to series</Link>
      <h1>Season {params.seasonNumber}</h1>
      <div className="episode-list">
        {episodes.map((episode) => (
          <Link
            key={episode.episode_number}
            href={`/?type=tv&id=${encodeURIComponent(params.id)}&season=${encodeURIComponent(params.seasonNumber)}&episode=${encodeURIComponent(String(episode.episode_number))}&title=${encodeURIComponent(episode.name)}`}
            className="episode-card"
          >
            {episode.still_path
              ? <img src={`https://image.tmdb.org/t/p/w185${episode.still_path}`} alt="" />
              : <div className="episode-card-empty">E{episode.episode_number}</div>}
            <div>
              <strong>{episode.episode_number}. {episode.name}</strong>
              {episode.overview && <p>{episode.overview}</p>}
              <small>{episode.runtime ? `${episode.runtime} min` : "Runtime unavailable"}{episode.air_date ? ` · ${episode.air_date}` : ""}</small>
            </div>
          </Link>
        ))}
        {episodes.length === 0 && <div className="detail-loading" role="status">Loading episodes…</div>}
      </div>
    </main>
  );
}
