import { useEffect, useState } from "react";
import {
  Bookmark,
  Download,
  ExternalLink,
  Heart,
  Library,
  ListVideo,
  Play,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { PosterArt } from "./PosterArt";

export interface CastMember {
  id: number;
  name: string;
  character: string;
  profilePath: string | null;
}

export interface WatchRecommendation {
  id: number;
  mediaType: "movie" | "tv";
  title: string;
  posterPath: string | null;
  backdropPath: string | null;
  releaseDate: string;
  rating: number;
  language: string;
}

export interface WatchDetailMeta {
  id: number;
  title: string;
  originalTitle?: string;
  tagline?: string;
  posterPath: string | null;
  backdropPath: string | null;
  releaseDate?: string;
  firstAirDate?: string;
  runtime?: number | null;
  rating?: number;
  genres?: string[];
  language?: string;
  overview?: string;
  director?: string;
  cast?: CastMember[];
  trailerKey?: string | null;
  recommendations?: WatchRecommendation[];
  numberOfSeasons?: number;
  ottReleases?: Array<{
    type: string;
    releaseDate: string;
    releaseAt: string | null;
    season: number | null;
    providerId: number | null;
    providerName: string | null;
    verificationStatus: string | null;
  }>;
  theatricalDate?: string | null;
  theaterPrintAssessment?: {
    score: number;
    strongKeywordMatch: boolean;
    ambiguousKeywordMatch: boolean;
    action: "allow" | "review" | "reject";
    flaggedCount?: number;
  };
}

export interface SourceSummary {
  id: string;
  provider?: string | null;
  sourceType?: string | null;
  label?: string | null;
  originalFilename?: string | null;
  quality?: string | null;
  resolution?: string | null;
  language?: string | null;
  audioLanguages?: string[];
  container?: string | null;
  fileSize?: number | null;
  supportsStreaming?: boolean | null;
  telegramUrl?: string | null;
}

interface WatchDetailsSectionProps {
  title: string;
  mediaType: "movie" | "tv";
  tmdbId: string;
  poster: string;
  overview: string;
  year: string;
  isLiked: boolean;
  isWatchlisted: boolean;
  onToggleLike: () => void;
  onToggleWatchlist: () => void;
  onOpenLibrary: () => void;
  libraryError: string;
  detail: WatchDetailMeta | null;
  activeSource: SourceSummary | null;
  availableSources?: SourceSummary[];
  onDownloadSource?: (source: SourceSummary) => Promise<void>;
  onPlaySource?: (source: SourceSummary) => Promise<boolean | undefined> | boolean | undefined;
  isOwner?: boolean;
  onDeleteMedia?: () => Promise<void>;
  onOpenEpisodes?: () => void;
  playbackSourceValue: string;
  canUseProviderEmbed: boolean;
  onSelectPlaybackSource: (value: string) => void;
}

function formatRuntime(minutes: number | null | undefined): string {
  if (!minutes || !Number.isFinite(minutes) || minutes <= 0) return "";
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (!hrs) return `${mins}m`;
  return mins ? `${hrs}h ${mins}m` : `${hrs}h`;
}

function formatReleaseDate(raw: string | undefined): string {
  if (!raw) return "";
  const parsed = new Date(`${raw}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return raw;
  return parsed.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function formatLanguageLabel(code: string): string {
  const map: Record<string, string> = {
    en: "English",
    hi: "Hindi",
    ta: "Tamil",
    te: "Telugu",
    ml: "Malayalam",
    kn: "Kannada",
    ja: "Japanese",
    ko: "Korean",
    es: "Spanish",
    fr: "French",
    de: "German",
  };
  const key = code.trim().toLowerCase();
  return map[key] || (key.length <= 3 ? code.toUpperCase() : code.trim());
}

function formatSourceSize(bytes: number | null | undefined): string | null {
  if (!Number.isFinite(bytes) || !bytes || bytes < 0) return null;
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const digits = unitIndex === 0 || value >= 10 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[unitIndex]}`;
}

function sourceDescription(source: SourceSummary): string {
  const label = source.label?.trim();
  if (label) {
    const humanized = label.replace(/[_-]+/g, " ").replace(/\s+/g, " ");
    return humanized.charAt(0).toUpperCase() + humanized.slice(1);
  }

  const kind = (source.sourceType || source.provider || "").toLowerCase();
  if (kind.includes("telegram")) return "Telegram";
  if (kind.startsWith("direct")) return "Direct download";
  if (kind.includes("cloud")) return "Cloud download";
  return kind ? kind.replace(/[_-]+/g, " ") : "Available source";
}

function sourceOptionLabel(source: SourceSummary, index: number): string {
  const quality = source.resolution || source.quality || "Quality unknown";
  const size = formatSourceSize(source.fileSize) || "Size not reported";
  return `Source ${index + 1} · ${sourceDescription(source)} · ${quality} · ${size}`;
}

export default function WatchDetailsSection({
  title,
  mediaType,
  tmdbId,
  poster,
  overview,
  year,
  isLiked,
  isWatchlisted,
  onToggleLike,
  onToggleWatchlist,
  onOpenLibrary,
  libraryError,
  detail,
  activeSource,
  availableSources = [],
  onDownloadSource,
  onPlaySource,
  isOwner = false,
  onDeleteMedia,
  onOpenEpisodes,
  playbackSourceValue,
  canUseProviderEmbed,
  onSelectPlaybackSource,
}: WatchDetailsSectionProps) {
  const [trailerOpen, setTrailerOpen] = useState(false);
  const [downloadSourceId, setDownloadSourceId] = useState("");
  const [downloadPending, setDownloadPending] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const [playPending, setPlayPending] = useState(false);
  const [playError, setPlayError] = useState("");
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  useEffect(() => {
    setTrailerOpen(false);
  }, [tmdbId, title]);

  useEffect(() => {
    if (!trailerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setTrailerOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [trailerOpen]);

  const resolvedTitle = detail?.title || title || "Untitled";
  const resolvedPoster = detail?.posterPath || poster || null;
  const resolvedOverview = detail?.overview || overview || "";
  const resolvedReleaseRaw = detail?.releaseDate || detail?.firstAirDate || "";
  const resolvedYear = year || (resolvedReleaseRaw ? resolvedReleaseRaw.slice(0, 4) : "");
  const formattedRuntime = formatRuntime(detail?.runtime);
  const formattedDate = formatReleaseDate(resolvedReleaseRaw);
  const numericTmdbId = /^\d+$/.test(tmdbId) ? Number(tmdbId) : null;
  const qualityBadge = activeSource?.resolution || activeSource?.quality || "";
  const downloadSource = availableSources.find((source) => source.id === downloadSourceId)
    || availableSources[0]
    || activeSource
    || null;
  const catalogSources = availableSources.filter((source) =>
    source.provider !== "torrent" && source.supportsStreaming === true
  );
  const torrentSources = availableSources.filter((source) => source.provider === "torrent");

  const audioList = (() => {
    const list: string[] = [];
    const addLanguage = (language: string | null | undefined) => {
      if (!language) return;
      const label = formatLanguageLabel(language);
      if (!list.some((item) => item.toLowerCase() === label.toLowerCase())) list.push(label);
    };
    for (const source of [activeSource, ...availableSources]) {
      source?.audioLanguages?.forEach(addLanguage);
      addLanguage(source?.language);
    }
    addLanguage(detail?.language);
    return list;
  })();

  const genres = detail?.genres ?? [];
  const cast = detail?.cast ?? [];
  const trailerKey = detail?.trailerKey ?? null;

  useEffect(() => {
    if (!availableSources.some((source) => source.id === downloadSourceId)) {
      setDownloadSourceId(availableSources[0]?.id || "");
    }
  }, [availableSources, downloadSourceId]);

  const handleDownload = async () => {
    if (!downloadSource || !onDownloadSource) return;
    setDownloadPending(true);
    setDownloadError("");
    try {
      await onDownloadSource(downloadSource);
    } catch (error) {
      setDownloadError(error instanceof Error ? error.message : "Could not prepare this download.");
    } finally {
      setDownloadPending(false);
    }
  };

  const handlePlaySource = async () => {
    if (!downloadSource || !onPlaySource) return;
    setPlayPending(true);
    setPlayError("");
    try {
      const selected = await onPlaySource(downloadSource);
      if (selected === false) {
        setPlayError("This link could not be played. Try another source or download it.");
      }
    } catch (error) {
      setPlayError(error instanceof Error ? error.message : "Could not start this source.");
    } finally {
      setPlayPending(false);
    }
  };

  const handleDeleteMedia = async () => {
    if (!onDeleteMedia || !window.confirm(`Delete "${resolvedTitle}" from Movi4u everywhere?`)) return;
    setDeletePending(true);
    setDeleteError("");
    try {
      await onDeleteMedia();
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "Could not delete this title.");
    } finally {
      setDeletePending(false);
    }
  };

  return (
    <>
      <section className="watch-info-card" aria-label="Title information">
        <div className="watch-info-poster">
          <PosterArt
            title={resolvedTitle}
            mediaType={mediaType}
            releaseYear={resolvedYear}
            tmdbId={numericTmdbId}
            posterPath={resolvedPoster}
            fetchRemote={false}
          />
        </div>

        <div className="watch-info-body">
          <div className="watch-info-title-row">
            <h1>{resolvedTitle}</h1>
            <div className="watch-info-icon-actions">
              <button
                type="button"
                className={`watch-circle-btn${isWatchlisted ? " is-active" : ""}`}
                onClick={onToggleWatchlist}
                aria-pressed={isWatchlisted}
                aria-label={isWatchlisted ? "Remove from watchlist" : "Add to watchlist"}
                title={isWatchlisted ? "In watchlist" : "Add to watchlist"}
              >
                <Bookmark size={16} fill={isWatchlisted ? "currentColor" : "none"} />
              </button>
              <button
                type="button"
                className={`watch-circle-btn${isLiked ? " is-active" : ""}`}
                onClick={onToggleLike}
                aria-pressed={isLiked}
                aria-label={isLiked ? "Unlike title" : "Like title"}
                title={isLiked ? "Liked" : "Like"}
              >
                <Heart size={16} fill={isLiked ? "currentColor" : "none"} />
              </button>
              {isOwner && onDeleteMedia ? (
                <button
                  type="button"
                  className="watch-circle-btn"
                  onClick={() => void handleDeleteMedia()}
                  disabled={deletePending}
                  aria-label={deletePending ? "Deleting title" : "Delete title everywhere"}
                  title={deletePending ? "Deleting title" : "Delete title everywhere"}
                >
                  <Trash2 size={16} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>

          {detail?.tagline ? <p className="watch-info-tagline">{detail.tagline}</p> : null}

          <div className="watch-meta-pills">
            <span className="watch-pill is-green">
              {mediaType === "tv" ? "Series" : "Movie"}
            </span>
            {resolvedYear ? <span className="watch-pill">{resolvedYear}</span> : null}
            {formattedRuntime ? <span className="watch-pill">{formattedRuntime}</span> : null}
            {qualityBadge ? <span className="watch-pill is-amber">{qualityBadge}</span> : null}
              {detail?.ottReleases?.[0] ? (
                <span className="watch-pill">
                  OTT {detail.ottReleases[0].providerName ? `${detail.ottReleases[0].providerName} · ` : ""}
                  {formatReleaseDate(detail.ottReleases[0].releaseDate)}
                  {detail.ottReleases[0].season ? ` · S${detail.ottReleases[0].season}` : ""}
                </span>
              ) : null}
            {detail?.rating ? (
              <span className="watch-pill is-rating">
                <Star size={11} fill="currentColor" aria-hidden="true" />
                {detail.rating.toFixed(1)}
              </span>
            ) : null}
          </div>

          {resolvedOverview ? <p className="watch-info-overview">{resolvedOverview}</p> : null}

          <div className="watch-cta-row">
            {trailerKey ? (
              <button
                type="button"
                className="watch-trailer-btn"
                onClick={() => setTrailerOpen(true)}
              >
                <Play size={14} fill="currentColor" aria-hidden="true" />
                <span>Watch trailer</span>
              </button>
            ) : null}

            {mediaType === "tv" && onOpenEpisodes ? (
              <button type="button" className="m4u-btn-secondary is-compact" onClick={onOpenEpisodes}>
                <ListVideo size={14} aria-hidden="true" />
                <span>Episodes</span>
              </button>
            ) : null}

            <button type="button" className="m4u-btn-secondary is-compact" onClick={onOpenLibrary}>
              <Library size={14} aria-hidden="true" />
              <span>My library</span>
            </button>
          </div>

          <div className="watch-source-box">
            {downloadSource && availableSources.length > 1 ? (
              <label className="watch-source-picker">
                <span>Download source</span>
                <select
                  aria-label="Download source"
                  value={downloadSource.id}
                  onChange={(event) => setDownloadSourceId(event.target.value)}
                >
                  {availableSources.map((source, index) => (
                    <option key={source.id} value={source.id}>
                      {sourceOptionLabel(source, index)}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            <label className="watch-source-picker">
              <span>Playback source</span>
              <select
                aria-label="Playback source"
                value={playbackSourceValue}
                onChange={(event) => onSelectPlaybackSource(event.target.value)}
              >
                <option value="movi">Movi4u automatic</option>
                {canUseProviderEmbed ? <option value="provider">Stream provider embed</option> : null}
                {canUseProviderEmbed ? (
                  <optgroup label="External streaming servers">
                    <option value="embed:moviesapi">MoviesAPI</option>
                    <option value="embed:cinezo">Cinezo</option>
                    <option value="embed:cinesrc">CineSrc</option>
                    <option value="embed:peestream">PeeStream</option>
                    <option value="embed:flaxmovies">FlaxMovies</option>
                    <option value="embed:videasy">Videasy</option>
                    <option value="embed:vidsrc">VidSrc</option>
                  </optgroup>
                ) : null}
                {catalogSources.length ? (
                  <optgroup label="Movi4u indexed / scraped">
                    {catalogSources.map((source, index) => (
                      <option key={source.id} value={`source:${source.id}`}>
                        {sourceOptionLabel(source, index)}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
                {torrentSources.length ? (
                  <optgroup label="Browser torrent">
                    {torrentSources.map((source, index) => (
                      <option key={source.id} value={`source:${source.id}`}>
                        {sourceOptionLabel(source, index)}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
              </select>
            </label>

            {downloadSource ? (
              <div className="watch-source-facts" aria-live="polite">
                <span><strong>Download quality:</strong>{" "}{downloadSource.resolution || downloadSource.quality || "Unknown"}</span>
                {formatSourceSize(downloadSource.fileSize) && (
                  <span><strong>File size:</strong>{" "}{formatSourceSize(downloadSource.fileSize)}</span>
                )}
                {downloadSource.language ? (
                  <span><strong>Language:</strong>{" "}{formatLanguageLabel(downloadSource.language)}</span>
                ) : null}
                <span><strong>Source:</strong>{" "}{sourceDescription(downloadSource)}</span>
                {downloadSource.originalFilename ? (
                  <span className="watch-source-filename" title={downloadSource.originalFilename}>
                    <strong>File name:</strong>{" "}{downloadSource.originalFilename}
                  </span>
                ) : null}
                {downloadSource.telegramUrl ? (
                  <a className="watch-source-link" href={downloadSource.telegramUrl} target="_blank" rel="noopener noreferrer">
                    <span>Open in Telegram</span>
                    <ExternalLink size={12} aria-hidden="true" />
                  </a>
                ) : null}
              </div>
            ) : null}

            {(downloadSource && (onDownloadSource || onPlaySource)) ? (
              <div className="watch-cta-row">
                {downloadSource && onPlaySource ? (
                  <button
                    type="button"
                    className="m4u-btn-primary is-compact"
                    onClick={() => void handlePlaySource()}
                    disabled={playPending}
                  >
                    <Play size={14} fill="currentColor" aria-hidden="true" />
                    <span>{playPending ? "Starting playback" : "Play source"}</span>
                  </button>
                ) : null}
                {downloadSource && onDownloadSource ? (
                  <button
                    type="button"
                    className="m4u-btn-secondary is-compact"
                    onClick={() => void handleDownload()}
                    disabled={downloadPending}
                  >
                    <Download size={14} aria-hidden="true" />
                    <span>{downloadPending ? "Preparing download" : downloadSource.provider === "direct" && downloadSource.telegramUrl ? "Open in Telegram" : "Download"}</span>
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>

          {playError ? <p className="library-inline-error" role="alert">{playError}</p> : null}
          {deleteError ? <p className="library-inline-error" role="alert">{deleteError}</p> : null}
          {downloadError ? <p className="library-inline-error" role="alert">{downloadError}</p> : null}
          {libraryError ? (
            <p className="library-inline-error" role="alert">
              {libraryError}
            </p>
          ) : null}

          {(audioList.length > 0 || genres.length > 0 || detail?.director || formattedDate) && (
            <div className="watch-spec-grid">
              {audioList.length > 0 && (
                <div className="watch-spec-item">
                  <span className="watch-spec-label">Audio</span>
                  <div className="watch-spec-chips">
                    {audioList.map((item) => (
                      <span className="watch-spec-chip" key={item}>
                        {item}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {genres.length > 0 && (
                <div className="watch-spec-item">
                  <span className="watch-spec-label">Genres</span>
                  <div className="watch-spec-chips">
                    {genres.map((genre) => (
                      <span className="watch-spec-chip" key={genre}>
                        {genre}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {detail?.director && (
                <div className="watch-spec-item">
                  <span className="watch-spec-label">
                    {mediaType === "tv" ? "Creator" : "Director"}
                  </span>
                  <span className="watch-spec-value is-underlined">{detail.director}</span>
                </div>
              )}

              {formattedDate && (
                <div className="watch-spec-item">
                  <span className="watch-spec-label">Released</span>
                  <span className="watch-spec-value">{formattedDate}</span>
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {cast.length > 0 && (
        <section className="watch-cast-section" aria-label="Cast">
          <h2 className="watch-subheading">Cast</h2>
          <div className="watch-cast-row">
            {cast.map((member) => (
              <div className="watch-cast-card" key={`${member.id}-${member.name}`}>
                <div className="watch-cast-avatar">
                  {member.profilePath ? (
                    <img
                      src={`https://image.tmdb.org/t/p/w185${member.profilePath}`}
                      alt={member.name}
                      loading="lazy"
                    />
                  ) : (
                    <span>{member.name.slice(0, 2).toUpperCase()}</span>
                  )}
                </div>
                <strong className="watch-cast-name">{member.name}</strong>
                {member.character ? (
                  <span className="watch-cast-role">{member.character}</span>
                ) : null}
              </div>
            ))}
          </div>
        </section>
      )}

      {trailerOpen && trailerKey && (
        <div
          className="watch-trailer-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`${resolvedTitle} trailer`}
          onClick={() => setTrailerOpen(false)}
        >
          <div className="watch-trailer-modal" onClick={(event) => event.stopPropagation()}>
            <div className="watch-trailer-modal-head">
              <strong>{resolvedTitle} — Trailer</strong>
              <button
                type="button"
                className="auth-popover-close"
                onClick={() => setTrailerOpen(false)}
                aria-label="Close trailer"
              >
                <X size={15} />
              </button>
            </div>
            <div className="watch-trailer-frame-wrap">
              <iframe
                src={`https://www.youtube.com/embed/${encodeURIComponent(trailerKey)}?autoplay=1&rel=0`}
                title={`${resolvedTitle} trailer`}
                allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
                allowFullScreen
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
