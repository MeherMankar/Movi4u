import { useEffect, useState } from "react";
import { Link, useParams } from "wouter";
import { ArrowLeft, Calendar, Clock, Play } from "lucide-react";
import Navbar from "./Navbar";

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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    const query = new URLSearchParams({ tmdbId: params.id, season: params.seasonNumber });
    fetch(`/api/season-episodes?${query.toString()}`, { signal: controller.signal })
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error("Episodes unavailable."))))
      .then((data) => {
        setEpisodes(data.episodes || []);
        setError("");
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Episodes unavailable.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [params.id, params.seasonNumber]);

  return (
    <div className="m4u-page-shell">
      <Navbar activePage="detail" />

      <main className="detail-shell">
        <div className="detail-container">
          <Link href={`/tv/${params.id}`} className="detail-breadcrumb">
            <ArrowLeft size={15} aria-hidden="true" />
            <span>Back to series</span>
          </Link>

          <div className="episode-header">
            <div>
              <p className="m4u-eyebrow">Season {params.seasonNumber}</p>
              <h1>Episodes</h1>
            </div>
            {!loading && !error && (
              <span className="m4u-count-label">
                {episodes.length} {episodes.length === 1 ? "episode" : "episodes"}
              </span>
            )}
          </div>

          {error ? (
            <div className="detail-error" role="alert">
              <p>{error}</p>
            </div>
          ) : loading ? (
            <div className="detail-loading" role="status">
              <div className="cine-spinner" />
              <span>Loading episodes…</span>
            </div>
          ) : (
            <div className="episode-list">
              {episodes.map((episode) => (
                <a
                  key={episode.episode_number}
                  href={`${import.meta.env.BASE_URL}?type=tv&id=${encodeURIComponent(params.id)}&season=${encodeURIComponent(params.seasonNumber)}&episode=${encodeURIComponent(String(episode.episode_number))}&title=${encodeURIComponent(episode.name)}`}
                  className="episode-card"
                >
                  <div className="episode-card-thumb">
                    {episode.still_path ? (
                      <img
                        src={`https://image.tmdb.org/t/p/w300${episode.still_path}`}
                        alt={episode.name}
                        loading="lazy"
                      />
                    ) : (
                      <div className="episode-card-empty">
                        E{String(episode.episode_number).padStart(2, "0")}
                      </div>
                    )}
                    <span className="episode-play-badge" aria-hidden="true">
                      <Play size={14} fill="currentColor" />
                    </span>
                  </div>
                  <div className="episode-card-body">
                    <div className="episode-card-top">
                      <span className="episode-number-pill">
                        Episode {String(episode.episode_number).padStart(2, "0")}
                      </span>
                      <div className="episode-meta-items">
                        {episode.runtime ? (
                          <span>
                            <Clock size={12} aria-hidden="true" />
                            {episode.runtime} min
                          </span>
                        ) : null}
                        {episode.air_date ? (
                          <span>
                            <Calendar size={12} aria-hidden="true" />
                            {episode.air_date}
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <strong>{episode.name}</strong>
                    {episode.overview ? <p>{episode.overview}</p> : null}
                  </div>
                </a>
              ))}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
