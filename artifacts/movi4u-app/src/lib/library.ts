export interface LibraryEntry {
  key: string;
  type: string;
  title: string;
  poster: string;
  overview: string;
  year: string;
  tmdbId: string;
  imdbId: string;
  season: number;
  episode: number;
  liked: boolean;
  watchlisted: boolean;
  lastPlayedAt: number;
  position?: number;
  duration?: number;
}

export type LibrarySection = "continue" | "watchlist" | "liked";

const STORAGE_KEY = "movi4u:library:v1";
const LEGACY_STORAGE_KEY = "cinebot:library:v1";

export function createLibraryEntry(
  input: Omit<LibraryEntry, "key" | "liked" | "watchlisted" | "lastPlayedAt">,
): LibraryEntry {
  const identity = input.tmdbId || input.imdbId || input.title.trim().toLowerCase();
  return {
    ...input,
    key: `${input.type}:${identity}`,
    liked: false,
    watchlisted: false,
    lastPlayedAt: 0,
    position: 0,
    duration: 0,
  };
}

function isLibraryEntry(value: unknown): value is LibraryEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<LibraryEntry>;
  return typeof entry.key === "string"
    && typeof entry.type === "string"
    && typeof entry.title === "string"
    && typeof entry.poster === "string"
    && typeof entry.overview === "string"
    && typeof entry.year === "string"
    && typeof entry.tmdbId === "string"
    && typeof entry.imdbId === "string"
    && typeof entry.season === "number"
    && typeof entry.episode === "number"
    && typeof entry.liked === "boolean"
    && typeof entry.watchlisted === "boolean"
    && typeof entry.lastPlayedAt === "number"
    && (entry.position === undefined || typeof entry.position === "number")
    && (entry.duration === undefined || typeof entry.duration === "number");
}

export function getLibraryEntries(): LibraryEntry[] {
  const raw = window.localStorage.getItem(STORAGE_KEY);
  const legacyRaw = raw ? null : window.localStorage.getItem(LEGACY_STORAGE_KEY);
  const source = raw || legacyRaw;
  if (!source) return [];

  try {
    const parsed: unknown = JSON.parse(source);
    if (!Array.isArray(parsed)) return [];
    const entries = parsed.filter(isLibraryEntry);
    if (!raw && legacyRaw) {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
      } catch (error) {
        console.warn("Could not migrate the saved library to Movi4u storage.", error);
      }
    }
    return entries;
  } catch (error) {
    console.warn("Could not read the saved Movi4u library.", error);
    return [];
  }
}

function writeLibraryEntries(entries: LibraryEntry[]): void {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  window.dispatchEvent(new Event("movi4u:library-updated"));
}

export function recordLibraryPlayback(entry: LibraryEntry): LibraryEntry {
  const entries = getLibraryEntries();
  const previous = entries.find((saved) => saved.key === entry.key);
  const updated: LibraryEntry = {
    ...entry,
    liked: previous?.liked ?? entry.liked,
    watchlisted: previous?.watchlisted ?? entry.watchlisted,
    position: previous?.position ?? entry.position,
    duration: previous?.duration ?? entry.duration,
    lastPlayedAt: Date.now(),
  };
  writeLibraryEntries([
    updated,
    ...entries.filter((saved) => saved.key !== entry.key),
  ]);
  return updated;
}

export function updateLibraryEntry(entry: LibraryEntry): LibraryEntry {
  const entries = getLibraryEntries();
  const previous = entries.find((saved) => saved.key === entry.key);
  const updated = {
    ...previous,
    ...entry,
    lastPlayedAt: previous?.lastPlayedAt ?? entry.lastPlayedAt,
  };
  writeLibraryEntries([
    updated,
    ...entries.filter((saved) => saved.key !== entry.key),
  ]);
  return updated;
}

export function removeLibraryEntries(keys: string[], section: LibrarySection): void {
  if (!keys.length) return;
  const selected = new Set(keys);
  const entries = getLibraryEntries();
  writeLibraryEntries(entries.map((entry) => {
    if (!selected.has(entry.key)) return entry;
    if (section === "watchlist") return { ...entry, watchlisted: false };
    if (section === "liked") return { ...entry, liked: false };
    return { ...entry, lastPlayedAt: 0, position: 0, duration: 0 };
  }));
}

export function updateLibraryPlayback(key: string, position: number, duration: number): void {
  if (!Number.isFinite(position) || !Number.isFinite(duration) || duration <= 0 || position < 0) return;
  const entries = getLibraryEntries();
  const previous = entries.find((saved) => saved.key === key);
  if (!previous) return;
  const updated: LibraryEntry = {
    ...previous,
    position: position / duration >= 0.95 ? 0 : position,
    duration: position / duration >= 0.95 ? 0 : duration,
    lastPlayedAt: Date.now(),
  };
  writeLibraryEntries([
    updated,
    ...entries.filter((saved) => saved.key !== key),
  ]);
}

export function getPlayerUrl(entry: LibraryEntry): string {
  const params = new URLSearchParams({
    type: entry.type,
    title: entry.title,
    season: String(entry.season),
    episode: String(entry.episode),
  });
  if (entry.tmdbId) params.set("id", entry.tmdbId);
  if (entry.imdbId) params.set("imdb", entry.imdbId);
  if (entry.poster) params.set("poster", entry.poster);
  if (entry.overview) params.set("overview", entry.overview);
  if (entry.year) params.set("year", entry.year);
  if (entry.position && entry.duration) {
    params.set("pos", String(Math.round(entry.position)));
  }
  return `${import.meta.env.BASE_URL}?${params.toString()}`;
}
