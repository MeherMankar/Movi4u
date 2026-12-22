import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Bookmark, Compass, Menu, Play, Search, X } from "lucide-react";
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
  const baseUrl = import.meta.env.BASE_URL;
  const controlled = typeof searchTerm === "string" && onSearchTermChange && onSearchSubmit;
  const [localTerm, setLocalTerm] = useState("");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const currentTerm = controlled ? searchTerm : localTerm;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMobileMenuOpen(false);
        return;
      }
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || target?.isContentEditable) return;
      event.preventDefault();
      inputRef.current?.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    if (controlled && onSearchSubmit) {
      onSearchSubmit(event);
      return;
    }
    event.preventDefault();
    const trimmed = localTerm.trim();
    const targetUrl = trimmed
      ? `${baseUrl}?query=${encodeURIComponent(trimmed)}`
      : baseUrl;
    window.location.assign(targetUrl);
  }

  function handleClear() {
    if (controlled && onSearchClear) {
      onSearchClear();
    } else {
      setLocalTerm("");
    }
  }

  return (
    <header className={`m4u-navbar${mobileMenuOpen ? " is-menu-open" : ""}`}>
      <div className="m4u-navbar-inner">
        <button
          type="button"
          className="m4u-mobile-menu-toggle"
          aria-label={mobileMenuOpen ? "Close navigation menu" : "Open navigation menu"}
          aria-controls="m4u-primary-navigation"
          aria-expanded={mobileMenuOpen}
          onClick={() => setMobileMenuOpen((open) => !open)}
        >
          {mobileMenuOpen ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
        </button>

        <div className="m4u-navbar-left">
          <a className="m4u-brand" href={baseUrl} aria-label="Movi4u home">
            <span className="m4u-brand-mark" aria-hidden="true">
              <Play size={12} fill="currentColor" strokeWidth={0} />
            </span>
            <span className="m4u-brand-word">Movi4u</span>
          </a>

          <nav className="m4u-nav-links" id="m4u-primary-navigation" aria-label="Primary">
            <a
              href={baseUrl}
              className={`m4u-nav-link${activePage === "discover" ? " is-active" : ""}`}
              onClick={() => setMobileMenuOpen(false)}
            >
              <Compass size={16} strokeWidth={1.5} aria-hidden="true" />
              <span>Discover</span>
            </a>
            <a
              href={`${baseUrl}?library=1`}
              className={`m4u-nav-link${activePage === "library" ? " is-active" : ""}`}
              onClick={() => setMobileMenuOpen(false)}
            >
              <Bookmark size={16} strokeWidth={1.5} aria-hidden="true" />
              <span>Library</span>
            </a>
          </nav>
        </div>

        <form className="m4u-search-bar" role="search" onSubmit={handleFormSubmit}>
          <label className="visually-hidden" htmlFor="catalog-search">
            Search movies and series
          </label>
          <Search className="m4u-search-icon" size={16} strokeWidth={1.5} aria-hidden="true" />
          <input
            ref={inputRef}
            id="catalog-search"
            type="search"
            value={currentTerm}
            onChange={(event) => {
              if (controlled && onSearchTermChange) onSearchTermChange(event.target.value);
              else setLocalTerm(event.target.value);
            }}
            placeholder="Search"
          />
          {currentTerm ? (
            <button
              type="button"
              className="m4u-search-clear"
              onClick={handleClear}
              aria-label="Clear search"
            >
              <X size={14} aria-hidden="true" />
            </button>
          ) : (
            <kbd className="m4u-search-kbd" aria-hidden="true">/</kbd>
          )}
          <button type="submit" className="m4u-search-submit">
            Search
          </button>
        </form>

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
