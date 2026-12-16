import { useEffect, useMemo, useState } from "react";
import {
  getLibraryEntries,
  getPlayerUrl,
  removeLibraryEntries,
  type LibraryEntry,
} from "../lib/library";
import ThemeToggle from "./ThemeToggle";

type LibraryTab = "continue" | "watchlist" | "liked";

const tabs: { id: LibraryTab; label: string }[] = [
  { id: "continue", label: "Continue watching" },
  { id: "watchlist", label: "Watchlist" },
  { id: "liked", label: "Liked" },
];

function posterSource(poster: string): string {
  if (!poster) return "";
  return poster.startsWith("http")
    ? poster
    : `https://image.tmdb.org/t/p/w342${poster}`;
}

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
    return entries.filter((entry) => {
      if (activeTab === "continue" && entry.lastPlayedAt === 0) return false;
      if (activeTab === "watchlist" && !entry.watchlisted) return false;
      if (activeTab === "liked" && !entry.liked) return false;
      if (!query) return true;
      return `${entry.title} ${entry.year} ${entry.overview}`.toLowerCase().includes(query);
    }).sort((a, b) => b.lastPlayedAt - a.lastPlayedAt);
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

  const allVisibleSelected = visibleEntries.length > 0
    && visibleEntries.every((entry) => selectedKeys.has(entry.key));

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
    <main className="library-shell">
      <header className="library-header">
        <a className="library-brand" href={import.meta.env.BASE_URL} aria-label="Movi4u home">MOVI4U</a>
        <nav className="library-header-nav" aria-label="Main navigation">
          <a href={import.meta.env.BASE_URL}>Browse catalog</a>
          <ThemeToggle />
          <span className="library-storage-note">Saved on this device</span>
        </nav>
      </header>

      <section className="library-intro">
        <p className="library-eyebrow">Your collection</p>
        <h1>Your library</h1>
        <p>Titles you like, want to watch, or have recently opened</p>
      </section>

      <nav className="library-tabs" aria-label="Library views">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            className={`library-tab${activeTab === tab.id ? " is-active" : ""}`}
            onClick={() => {
              setActiveTab(tab.id);
              setSelectedKeys(new Set());
            }}
            aria-pressed={activeTab === tab.id}
          >
            {tab.label}
            <span>{entries.filter((entry) => (
              tab.id === "continue" ? entry.lastPlayedAt > 0
                : tab.id === "watchlist" ? entry.watchlisted
                  : entry.liked
            )).length}</span>
          </button>
        ))}
      </nav>

      <div className="library-controls">
        <input
          className="library-search"
          type="search"
          value={searchQuery}
          onChange={(event) => {
            setSearchQuery(event.target.value);
            setSelectedKeys(new Set());
          }}
          placeholder="Search your library"
          aria-label="Search your library"
        />
        <span className="library-result-count">{visibleEntries.length} {visibleEntries.length === 1 ? "title" : "titles"}</span>
        <button
          className="library-bulk-button"
          type="button"
          onClick={toggleAllVisible}
          disabled={!visibleEntries.length}
        >
          {allVisibleSelected ? "Clear selection" : "Select visible"}
        </button>
        {selectedKeys.size > 0 && (
          <button className="library-bulk-button is-danger" type="button" onClick={removeSelected}>
            Remove {selectedKeys.size} selected
          </button>
        )}
      </div>

      {error && <p className="library-error" role="alert">{error}</p>}

      {visibleEntries.length === 0 ? (
        <div className="library-empty">
          <h2>{searchQuery ? "No titles match your search" : activeTab === "continue" ? "Nothing here yet" : "Your list is empty"}</h2>
          <p>
            {searchQuery
              ? "Try another title, year, or keyword."
              : activeTab === "continue"
              ? "Open a title from Movi4u and it will appear here."
              : "Use the buttons on a title’s player screen to add it here."}
          </p>
        </div>
      ) : (
        <section className="library-grid" aria-label={tabs.find((tab) => tab.id === activeTab)?.label}>
          {visibleEntries.map((entry) => (
            <article className={`library-card${selectedKeys.has(entry.key) ? " is-selected" : ""}`} key={entry.key}>
              <button
                className="library-card-open"
                onClick={() => window.location.assign(getPlayerUrl(entry))}
                aria-label={`Continue ${entry.title}`}
              >
                {posterSource(entry.poster) ? (
                  <img className="library-poster" src={posterSource(entry.poster)} alt="" />
                ) : (
                  <div className="library-poster library-poster-empty" aria-hidden="true">MOVI4U</div>
                )}
                <span className="library-card-copy">
                  <strong>{entry.title}</strong>
                  <span>{entry.type === "tv" || entry.type === "anime" ? "Series" : "Movie"}{entry.year ? ` · ${entry.year}` : ""}</span>
                  {(entry.type === "tv" || entry.type === "anime") && (
                    <span>Last opened: S{entry.season} · E{entry.episode}</span>
                  )}
                  {activeTab === "continue" && (
                    <span className="library-resume-label">
                      {entry.type === "tv" || entry.type === "anime"
                        ? "Resume this episode"
                        : "Play again"}
                    </span>
                  )}
                  {entry.position && entry.duration ? (
                    <span className="library-progress" aria-label="Playback progress">
                      <span style={{ width: `${Math.min(100, Math.max(2, entry.position / entry.duration * 100))}%` }} />
                    </span>
                  ) : null}
                </span>
              </button>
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
                  Select
                </label>
                <button className="library-remove" onClick={() => removeFromTab(entry)}>
                  {activeTab === "continue" ? "Remove from history" : `Remove from ${activeTab === "watchlist" ? "watchlist" : "liked"}`}
                </button>
              </div>
            </article>
          ))}
        </section>
      )}
    </main>
  );
}
