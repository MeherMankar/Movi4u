import { useEffect, useMemo, useState } from "react";
import {
  getLibraryEntries,
  getPlayerUrl,
  updateLibraryEntry,
  type LibraryEntry,
} from "../lib/library";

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
  const [error, setError] = useState("");

  useEffect(() => {
    const refresh = () => setEntries(getLibraryEntries());
    window.addEventListener("storage", refresh);
    window.addEventListener("mov4u:library-updated", refresh);
    return () => {
      window.removeEventListener("storage", refresh);
      window.removeEventListener("mov4u:library-updated", refresh);
    };
  }, []);

  const visibleEntries = useMemo(() => entries
    .filter((entry) => {
      if (activeTab === "continue") return entry.lastPlayedAt > 0;
      if (activeTab === "watchlist") return entry.watchlisted;
      return entry.liked;
    })
    .sort((a, b) => b.lastPlayedAt - a.lastPlayedAt), [entries, activeTab]);

  function removeFromTab(entry: LibraryEntry) {
    try {
      updateLibraryEntry({
        ...entry,
        ...(activeTab === "watchlist" ? { watchlisted: false } : { liked: false }),
      });
      setError("");
      setEntries(getLibraryEntries());
    } catch (writeError) {
      console.error("Could not update the Mov4u library.", writeError);
      setError("Could not save this change in your browser.");
    }
  }

  return (
    <main className="library-shell">
      <header className="library-header">
        <a className="library-brand" href={import.meta.env.BASE_URL} aria-label="Mov4u home">MOV4U</a>
        <span className="library-storage-note">Saved on this device</span>
      </header>

      <section className="library-intro">
        <p className="library-eyebrow">YOUR COLLECTION</p>
        <h1>Your library</h1>
        <p>Keep track of titles you like, want to watch, or have recently opened.</p>
      </section>

      <nav className="library-tabs" aria-label="Library views">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            className={`library-tab${activeTab === tab.id ? " is-active" : ""}`}
            onClick={() => setActiveTab(tab.id)}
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

      {error && <p className="library-error" role="alert">{error}</p>}

      {visibleEntries.length === 0 ? (
        <div className="library-empty">
          <h2>{activeTab === "continue" ? "Nothing here yet" : "Your list is empty"}</h2>
          <p>
            {activeTab === "continue"
              ? "Open a title from Mov4u and it will appear here."
              : "Use the buttons on a title’s player screen to add it here."}
          </p>
        </div>
      ) : (
        <section className="library-grid" aria-label={tabs.find((tab) => tab.id === activeTab)?.label}>
          {visibleEntries.map((entry) => (
            <article className="library-card" key={entry.key}>
              <button
                className="library-card-open"
                onClick={() => window.location.assign(getPlayerUrl(entry))}
                aria-label={`Continue ${entry.title}`}
              >
                {posterSource(entry.poster) ? (
                  <img className="library-poster" src={posterSource(entry.poster)} alt="" />
                ) : (
                  <div className="library-poster library-poster-empty" aria-hidden="true">M</div>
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
              {activeTab !== "continue" && (
                <button className="library-remove" onClick={() => removeFromTab(entry)}>
                  Remove from {activeTab === "watchlist" ? "watchlist" : "liked"}
                </button>
              )}
            </article>
          ))}
        </section>
      )}
    </main>
  );
}
