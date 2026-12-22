import { useEffect, useMemo, useState } from "react";
import { Bookmark, Clock, Compass, Heart, Play, Search, Trash2, X } from "lucide-react";
import {
  getLibraryEntries,
  getPlayerUrl,
  removeLibraryEntries,
  type LibraryEntry,
} from "../lib/library";
import Navbar from "./Navbar";
import { PosterArt } from "./PosterArt";

type LibraryTab = "continue" | "watchlist" | "liked";

const tabs: { id: LibraryTab; label: string; icon: typeof Clock }[] = [
  { id: "continue", label: "Continue watching", icon: Clock },
  { id: "watchlist", label: "Watchlist", icon: Bookmark },
  { id: "liked", label: "Liked", icon: Heart },
];

export default function LibraryHome() {
  const [entries, setEntries] = useState<LibraryEntry[]>(() => getLibraryEntries());
  const [activeTab, setActiveTab] = useState<LibraryTab>("continue");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState("");

  useEffect(() => {
    const refresh = () => setEntries(getLibraryEntries());
    window.addEventListener("storage", refresh);
    window.addEventListener("movi4u:library-updated", refresh);
    return () => {
      window.removeEventListener("storage", refresh);
      window.removeEventListener("movi4u:library-updated", refresh);
    };
  }, []);

  const visibleEntries = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return entries
      .filter((entry) => {
        if (activeTab === "continue" && entry.lastPlayedAt === 0) return false;
        if (activeTab === "watchlist" && !entry.watchlisted) return false;
        if (activeTab === "liked" && !entry.liked) return false;
        if (!query) return true;
        return `${entry.title} ${entry.year} ${entry.overview}`.toLowerCase().includes(query);
      })
      .sort((a, b) => b.lastPlayedAt - a.lastPlayedAt);
  }, [entries, activeTab, searchQuery]);

  function removeFromTab(entry: LibraryEntry) {
    try {
      removeLibraryEntries([entry.key], activeTab);
      setError("");
      setEntries(getLibraryEntries());
      setSelectedKeys((current) => {
        const next = new Set(current);
        next.delete(entry.key);
        return next;
      });
    } catch (writeError) {
      console.error("Could not update the Movi4u library.", writeError);
      setError("Could not save this change in your browser.");
    }
  }

  const allVisibleSelected =
    visibleEntries.length > 0 && visibleEntries.every((entry) => selectedKeys.has(entry.key));

  function toggleAllVisible() {
    setSelectedKeys((current) => {
      if (allVisibleSelected) return new Set();
      const next = new Set(current);
      visibleEntries.forEach((entry) => next.add(entry.key));
      return next;
    });
  }

  function removeSelected() {
    try {
      removeLibraryEntries([...selectedKeys], activeTab);
      setEntries(getLibraryEntries());
      setSelectedKeys(new Set());
      setError("");
    } catch (writeError) {
      console.error("Could not update the Movi4u library.", writeError);
      setError("Could not save this change in your browser.");
    }
  }

  return (
    <div className="m4u-page-shell">
      <Navbar activePage="library" />

      <main className="m4u-main">
        <section className="m4u-hero-intro">
          <p className="m4u-eyebrow">Your collection · Saved on this device</p>
          <h1>Your library</h1>
          <p className="m4u-subtitle">
            Titles you like, saved to watch later, or recently opened.
          </p>
        </section>

        <nav className="m4u-pill-tabs" aria-label="Library views">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const count = entries.filter((entry) =>
              tab.id === "continue"
                ? entry.lastPlayedAt > 0
                : tab.id === "watchlist"
                ? entry.watchlisted
                : entry.liked,
            ).length;
            return (
              <button
                key={tab.id}
                type="button"
                className={`m4u-pill-tab${activeTab === tab.id ? " is-active" : ""}`}
                onClick={() => {
                  setActiveTab(tab.id);
                  setSelectedKeys(new Set());
                }}
                aria-pressed={activeTab === tab.id}
              >
                <Icon size={14} aria-hidden="true" />
                <span>{tab.label}</span>
                <span className="m4u-pill-count">{count}</span>
              </button>
            );
          })}
        </nav>

        <div className="library-controls">
          <div className="library-search-wrap">
            <Search size={15} className="library-search-icon" aria-hidden="true" />
            <input
              className="library-search"
              type="search"
              value={searchQuery}
              onChange={(event) => {
                setSearchQuery(event.target.value);
                setSelectedKeys(new Set());
              }}
              placeholder="Filter your library…"
              aria-label="Search your library"
            />
            {searchQuery ? (
              <button
                type="button"
                className="library-search-clear"
                onClick={() => {
                  setSearchQuery("");
                  setSelectedKeys(new Set());
                }}
                aria-label="Clear library search"
              >
                <X size={14} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <span className="m4u-count-label">
            {visibleEntries.length} {visibleEntries.length === 1 ? "title" : "titles"}
          </span>
          <button
            className="m4u-btn-secondary is-compact"
            type="button"
            onClick={toggleAllVisible}
            disabled={!visibleEntries.length}
          >
            {allVisibleSelected ? "Clear selection" : "Select visible"}
          </button>
          {selectedKeys.size > 0 && (
            <button
              className="m4u-btn-danger is-compact"
              type="button"
              onClick={removeSelected}
            >
              <Trash2 size={13} aria-hidden="true" />
              <span>Remove {selectedKeys.size} selected</span>
            </button>
          )}
        </div>

        {error && (
          <p className="library-error" role="alert">
            {error}
          </p>
        )}

        {visibleEntries.length === 0 ? (
          <div className="m4u-status-card">
            <div className="m4u-status-icon" aria-hidden="true">
              {activeTab === "continue" ? (
                <Clock size={22} />
              ) : activeTab === "watchlist" ? (
                <Bookmark size={22} />
              ) : (
                <Heart size={22} />
              )}
            </div>
            <strong>
              {searchQuery
                ? "No titles match your search"
                : activeTab === "continue"
                ? "Nothing here yet"
                : "Your list is empty"}
            </strong>
            <p>
              {searchQuery
                ? "Try another title, year, or keyword."
                : activeTab === "continue"
                ? "Open a title from Movi4u and your playback progress will appear here."
                : "Use the watchlist or like buttons on any title to save it here."}
            </p>
            <a className="m4u-btn-primary" href={import.meta.env.BASE_URL}>
              <Compass size={15} aria-hidden="true" />
              <span>Browse catalog</span>
            </a>
          </div>
        ) : (
          <section
            className="m4u-grid"
            aria-label={tabs.find((tab) => tab.id === activeTab)?.label}
          >
            {visibleEntries.map((entry) => {
              const isSeries = entry.type === "tv" || entry.type === "anime";
              const numericTmdbId = /^\d+$/.test(entry.tmdbId) ? Number(entry.tmdbId) : null;
              const progressPct =
                entry.position && entry.duration
                  ? Math.min(100, Math.max(2, (entry.position / entry.duration) * 100))
                  : 0;

              return (
                <article
                  className={`m4u-card${selectedKeys.has(entry.key) ? " is-selected" : ""}`}
                  key={entry.key}
                >
                  <div className="m4u-card-media">
                    <button
                      type="button"
                      className="m4u-card-poster-btn"
                      onClick={() => window.location.assign(getPlayerUrl(entry))}
                      aria-label={`Continue ${entry.title}`}
                    >
                      <PosterArt
                        title={entry.title}
                        mediaType={isSeries ? "tv" : "movie"}
                        releaseYear={entry.year}
                        tmdbId={numericTmdbId}
                        posterPath={entry.poster || null}
                        fetchRemote={false}
                      />
                    </button>

                    <div className="m4u-card-overlay" aria-hidden="true">
                      <span className="m4u-card-play-fab">
                        <Play size={18} fill="currentColor" />
                      </span>
                    </div>

                    {progressPct > 0 ? (
                      <div className="library-card-progress-bar" aria-label="Playback progress">
                        <span style={{ width: `${progressPct}%` }} />
                      </div>
                    ) : null}
                  </div>

                  <div className="m4u-card-body">
                    <h3>
                      <button
                        type="button"
                        className="m4u-card-title-btn"
                        onClick={() => window.location.assign(getPlayerUrl(entry))}
                      >
                        {entry.title}
                      </button>
                    </h3>
                    <div className="m4u-card-meta">
                      <span>{isSeries ? "Series" : "Movie"}</span>
                      {entry.year ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{entry.year}</span>
                        </>
                      ) : null}
                      {isSeries ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>S{entry.season} E{entry.episode}</span>
                        </>
                      ) : null}
                    </div>
                    {activeTab === "continue" && (
                      <span className="library-resume-label">
                        {isSeries ? "Resume episode" : "Play again"}
                      </span>
                    )}
                    <div className="library-card-actions">
                      <label className="library-select">
                        <input
                          type="checkbox"
                          checked={selectedKeys.has(entry.key)}
                          onChange={(event) => {
                            setSelectedKeys((current) => {
                              const next = new Set(current);
                              if (event.target.checked) next.add(entry.key);
                              else next.delete(entry.key);
                              return next;
                            });
                          }}
                        />
                        <span>Select</span>
                      </label>
                      <button
                        type="button"
                        className="library-remove"
                        onClick={() => removeFromTab(entry)}
                        title={
                          activeTab === "continue"
                            ? "Remove"
                            : `Remove from ${activeTab === "watchlist" ? "watchlist" : "liked"}`
                        }
                      >
                        <Trash2 size={12} aria-hidden="true" />
                        <span>
                          {activeTab === "continue"
                            ? "Remove"
                            : "Remove"}
                        </span>
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </section>
        )}
      </main>
    </div>
  );
}
