import type { FormEvent, ReactNode } from "react";
import { Bookmark, Compass, Play, Search, X } from "lucide-react";
import AuthBar from "./AuthBar";
import LocalVideoPlayer from "./LocalVideoPlayer";
import ThemeToggle from "./ThemeToggle";

interface NavbarProps {
  activePage?: "discover" | "library" | "detail";
  searchTerm?: string;
  onSearchTermChange?: (value: string) => void;
  onSearchSubmit?: (event: FormEvent<HTMLFormElement>) => void;
  onSearchClear?: () => void;
  rightExtra?: ReactNode;
}

export default function Navbar({
  activePage = "discover",
  searchTerm,
  onSearchTermChange,
  onSearchSubmit,
  onSearchClear,
  rightExtra,
}: NavbarProps) {
  const hasSearch = typeof searchTerm === "string" && onSearchTermChange && onSearchSubmit;
  const baseUrl = import.meta.env.BASE_URL;

  return (
    <header className="m4u-navbar">
      <div className="m4u-navbar-inner">
        <div className="m4u-navbar-left">
          <a className="m4u-brand" href={baseUrl} aria-label="Movi4u home">
            <span className="m4u-brand-mark" aria-hidden="true">
              <Play size={13} fill="currentColor" strokeWidth={0} />
            </span>
            <span className="m4u-brand-word">MOVI4U</span>
          </a>

          <nav className="m4u-nav-links" aria-label="Primary">
            <a
              href={baseUrl}
              className={`m4u-nav-link${activePage === "discover" ? " is-active" : ""}`}
            >
              <Compass size={15} aria-hidden="true" />
              <span>Discover</span>
            </a>
            <a
              href={`${baseUrl}?library=1`}
              className={`m4u-nav-link${activePage === "library" ? " is-active" : ""}`}
            >
              <Bookmark size={15} aria-hidden="true" />
              <span>Library</span>
            </a>
          </nav>
        </div>

        {hasSearch && (
          <form className="m4u-search-bar" role="search" onSubmit={onSearchSubmit}>
            <label className="visually-hidden" htmlFor="catalog-search">
              Search movies and series
            </label>
            <Search className="m4u-search-icon" size={16} aria-hidden="true" />
            <input
              id="catalog-search"
              type="search"
              value={searchTerm}
              onChange={(event) => onSearchTermChange(event.target.value)}
              placeholder="Search titles, movies, or series…"
            />
            {searchTerm && onSearchClear && (
              <button
                type="button"
                className="m4u-search-clear"
                onClick={onSearchClear}
                aria-label="Clear search"
              >
                <X size={14} aria-hidden="true" />
              </button>
            )}
            <button type="submit" className="m4u-search-submit">
              Search
            </button>
          </form>
        )}

        <div className="m4u-navbar-actions">
          {rightExtra}
          <LocalVideoPlayer />
          <ThemeToggle />
          <AuthBar />
        </div>
      </div>
    </header>
  );
}

