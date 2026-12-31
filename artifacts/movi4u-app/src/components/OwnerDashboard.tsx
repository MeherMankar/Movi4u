import { useEffect, useState, type FormEvent } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  Cpu,
  Play,
  Radio,
  RefreshCw,
  Search,
  ShieldCheck,
} from "lucide-react";
import ThemeToggle from "./ThemeToggle";

type DashboardData = {
  overview?: Record<string, number>;
  channels?: Array<Record<string, unknown>>;
  jobs?: Array<Record<string, unknown>>;
};

type UsersData = {
  users?: Array<Record<string, unknown>>;
  page: number;
  totalPages: number;
  total: number;
};

type PagedData = { page: number; totalPages: number; total: number };
type BrowserTorrentSource = {
  id: string;
  provider?: string;
  quality?: string | null;
  label?: string | null;
  isActive?: boolean;
  torrentMagnet?: string | null;
};
type ArchiveTorrentResult = {
  identifier: string;
  title: string;
  year: string | null;
  licenseName: string;
  licenseUrl: string;
  itemUrl: string;
  magnetUri: string;
};

function csrfToken() {
  return document.cookie.split("; ").find((entry) => entry.startsWith("movi4u_csrf="))?.slice("movi4u_csrf=".length) || "";
}

async function api(path: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers);
  if (options.method && options.method !== "GET") headers.set("X-CSRF-Token", csrfToken());
  return fetch(`/api${path}`, { ...options, credentials: "include", headers });
}

function formatNumber(value: unknown): string {
  const num = Number(value);
  return Number.isFinite(num) ? num.toLocaleString() : "—";
}

function statusTone(status: unknown): string {
  const normalized = String(status || "").toLowerCase();
  if (["active", "available", "healthy", "completed", "success", "owner"].includes(normalized)) return "is-ok";
  if (["running", "queued", "idle", "pending"].includes(normalized)) return "is-info";
  if (["degraded", "paused", "warning"].includes(normalized)) return "is-warn";
  if (["suspended", "failed", "error", "unavailable", "revoked"].includes(normalized)) return "is-danger";
  return "";
}

export default function OwnerDashboard() {
  const [data, setData] = useState<DashboardData>({});
  const [users, setUsers] = useState<UsersData>({ page: 1, totalPages: 1, total: 0, users: [] });
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [authorized, setAuthorized] = useState<boolean | null>(null);
  const [audit, setAudit] = useState<PagedData & { logs?: Array<Record<string, unknown>> }>({ page: 1, totalPages: 1, total: 0, logs: [] });
  const [failures, setFailures] = useState<PagedData & { failures?: Array<Record<string, unknown>>; summary?: Array<Record<string, unknown>> }>({ page: 1, totalPages: 1, total: 0, failures: [], summary: [] });
  const [media, setMedia] = useState<PagedData & { media?: Array<Record<string, unknown>> }>({ page: 1, totalPages: 1, total: 0, media: [] });
  const [sources, setSources] = useState<PagedData & { sources?: Array<Record<string, unknown>> }>({ page: 1, totalPages: 1, total: 0, sources: [] });
  const [workers, setWorkers] = useState<Array<Record<string, unknown>>>([]);
  const [analytics, setAnalytics] = useState<Record<string, unknown>>({});
  const [auditFilters, setAuditFilters] = useState({ action: "", actorId: "", targetType: "", from: "", to: "" });
  const [auditPage, setAuditPage] = useState(1);
  const [refreshingMediaId, setRefreshingMediaId] = useState("");
  const [refreshNotice, setRefreshNotice] = useState("");
  const [torrentMedia, setTorrentMedia] = useState<Record<string, unknown> | null>(null);
  const [torrentSources, setTorrentSources] = useState<BrowserTorrentSource[]>([]);
  const [torrentMagnet, setTorrentMagnet] = useState("");
  const [torrentQuality, setTorrentQuality] = useState("1080p");
  const [torrentLabel, setTorrentLabel] = useState("");
  const [torrentBusy, setTorrentBusy] = useState(false);
  const [torrentNotice, setTorrentNotice] = useState("");
  const [torrentSearchQuery, setTorrentSearchQuery] = useState("");
  const [archiveTorrents, setArchiveTorrents] = useState<ArchiveTorrentResult[]>([]);
  const [torrentRightsConfirmed, setTorrentRightsConfirmed] = useState(false);

  async function loadTorrentSources(mediaId: string) {
    const response = await api(`/media/${encodeURIComponent(mediaId)}/torrent-sources`);
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(String(result.error || "Could not load browser torrents."));
    setTorrentSources((result.sources || []).filter((source: BrowserTorrentSource) =>
      source.provider === "torrent" && typeof source.torrentMagnet === "string"
    ));
  }

  async function manageTorrents(item: Record<string, unknown>) {
    const mediaId = String(item.id || "");
    if (!mediaId) return;
    setTorrentMedia(item);
    setTorrentSources([]);
    setTorrentNotice("");
    setTorrentSearchQuery(String(item.title || ""));
    setArchiveTorrents([]);
    setTorrentRightsConfirmed(false);
    setTorrentBusy(true);
    try {
      await loadTorrentSources(mediaId);
    } catch (caught) {
      setTorrentNotice(caught instanceof Error ? caught.message : "Could not load browser torrents.");
    } finally {
      setTorrentBusy(false);
    }
  }

  async function discoverTorrentsForMedia(item: Record<string, unknown>) {
    const mediaId = String(item.id || "");
    if (!mediaId || torrentBusy) return;
    setTorrentBusy(true);
    setTorrentNotice("");
    try {
      const response = await api(`/media/${encodeURIComponent(mediaId)}/discover-torrents`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(String(result.error || "Torrent discovery failed."));
      const added = Number(result.added) || 0;
      const total = Number(result.total) || 0;
      setTorrentNotice(`${String(item.title || "")}: Found ${total} torrents, added ${added} new sources.`);
      // Reload media list to update source counts
      const mediaResponse = await api("/owner/media?page=1&limit=20");
      if (mediaResponse.ok) setMedia(await mediaResponse.json());
    } catch (caught) {
      setTorrentNotice(caught instanceof Error ? caught.message : "Torrent discovery failed.");
    } finally {
      setTorrentBusy(false);
    }
  }

  async function addTorrent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!torrentMedia || !torrentRightsConfirmed) return;
    setTorrentBusy(true);
    setTorrentNotice("");
    try {
      const response = await api(`/media/${encodeURIComponent(String(torrentMedia.id))}/sources`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "torrent",
          sourceType: "webtorrent",
          sourceReference: torrentMagnet.trim(),
          quality: torrentQuality.trim() || null,
          label: torrentLabel.trim() || null,
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(String(result.error || "Could not add browser torrent."));
      setTorrentMagnet("");
      setTorrentLabel("");
      setTorrentRightsConfirmed(false);
      await loadTorrentSources(String(torrentMedia.id));
      setTorrentNotice("Browser torrent added.");
    } catch (caught) {
      setTorrentNotice(caught instanceof Error ? caught.message : "Could not add browser torrent.");
    } finally {
      setTorrentBusy(false);
    }
  }

  async function searchArchiveTorrents(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTorrentBusy(true);
    setTorrentNotice("");
    setArchiveTorrents([]);
    try {
      const params = new URLSearchParams({ query: torrentSearchQuery.trim() });
      const response = await api(`/torrent-discovery?${params}`);
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(String(result.error || "Could not search public-domain torrents."));
      setArchiveTorrents(Array.isArray(result.torrents) ? result.torrents : []);
      if (!result.torrents?.length) {
        setTorrentNotice(result.unavailableCount
          ? "Archive.org metadata could not be verified. Please retry."
          : "No matching public-domain torrents found.");
      } else if (result.unavailableCount) {
        setTorrentNotice(`${result.unavailableCount} Archive.org item(s) could not be verified and were omitted.`);
      }
    } catch (caught) {
      setTorrentNotice(caught instanceof Error ? caught.message : "Could not search public-domain torrents.");
    } finally {
      setTorrentBusy(false);
    }
  }

  async function updateTorrent(source: BrowserTorrentSource, remove = false) {
    if (remove && !window.confirm("Remove this browser torrent from the catalog?")) return;
    if (!torrentMedia) return;
    setTorrentBusy(true);
    setTorrentNotice("");
    try {
      const response = await api(`/sources/${encodeURIComponent(source.id)}`, remove
        ? { method: "DELETE" }
        : {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ isActive: source.isActive === false }),
          });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(String(result.error || "Could not update browser torrent."));
      await loadTorrentSources(String(torrentMedia.id));
      setTorrentNotice(remove ? "Browser torrent removed." : "Browser torrent listing updated.");
    } catch (caught) {
      setTorrentNotice(caught instanceof Error ? caught.message : "Could not update browser torrent.");
    } finally {
      setTorrentBusy(false);
    }
  }

  async function loadAudit(nextPage = auditPage) {
    const params = new URLSearchParams({ page: String(nextPage), limit: "20" });
    for (const [key, value] of Object.entries(auditFilters)) if (value) params.set(key, value);
    const response = await api(`/owner/audit?${params.toString()}`);
    if (!response.ok) throw new Error("Could not load audit logs.");
    setAudit(await response.json());
  }

  async function loadUsers(nextPage = page) {
    const response = await api(`/owner/users?page=${nextPage}&limit=20&query=${encodeURIComponent(query)}`);
    if (!response.ok) throw new Error("Could not load users.");
    setUsers(await response.json());
  }

  async function loadMedia(nextPage = media.page) {
    const response = await api(`/owner/media?page=${nextPage}&limit=20`);
    if (!response.ok) throw new Error("Could not load media catalog.");
    setMedia(await response.json());
  }

  useEffect(() => {
    (async () => {
      try {
        const me = await api("/auth/me");
        if (!me.ok) {
          setAuthorized(false);
          setLoading(false);
          return;
        }
        const meData = await me.json();
        if (meData.user?.role !== "owner") {
          setAuthorized(false);
          setLoading(false);
          return;
        }
        setAuthorized(true);
        const [dashboard, usersResponse, auditResponse, failuresResponse, mediaResponse, sourcesResponse, workersResponse, analyticsResponse] = await Promise.all([
          api("/owner/dashboard"),
          api("/owner/users?page=1&limit=20"),
          api("/owner/audit?page=1&limit=20"),
          api("/owner/playback-failures?page=1&limit=20"),
          api("/owner/media?page=1&limit=20"),
          api("/owner/media-sources?page=1&limit=20"),
          api("/owner/workers"),
          api("/owner/analytics"),
        ]);
        if (!dashboard.ok || !usersResponse.ok) throw new Error("Could not load dashboard data.");
        setData(await dashboard.json());
        setUsers(await usersResponse.json());
        if (auditResponse.ok) setAudit(await auditResponse.json());
        if (failuresResponse.ok) setFailures(await failuresResponse.json());
        if (mediaResponse.ok) setMedia(await mediaResponse.json());
        if (sourcesResponse.ok) setSources(await sourcesResponse.json());
        if (workersResponse.ok) setWorkers((await workersResponse.json()).workers || []);
        if (analyticsResponse.ok) setAnalytics(await analyticsResponse.json());
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : "Could not load dashboard.");
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  async function refreshSources(item: Record<string, unknown>) {
    const id = String(item.id);
    setRefreshingMediaId(id);
    setRefreshNotice("");
    try {
      const response = await api(`/owner/media/${encodeURIComponent(id)}/refresh-sources`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(String(result.error || "Source refresh failed."));
      setRefreshNotice(
        `${String(item.title || "Media")}: Added ${Number(result.added) || 0} sources, ` +
        `${Number(result.skipped) || 0} skipped, ${Number(result.failed) || 0} failed.`,
      );
      const mediaResponse = await api(`/owner/media?page=${media.page}&limit=20`);
      if (mediaResponse.ok) setMedia(await mediaResponse.json());
    } catch (caught) {
      setRefreshNotice(caught instanceof Error ? caught.message : "Source refresh failed.");
    } finally {
      setRefreshingMediaId("");
    }
  }

  async function userAction(id: string, action: "suspend" | "reactivate" | "sessions/revoke") {
    const response = await api(`/owner/users/${encodeURIComponent(id)}${action === "sessions/revoke" ? "/sessions/revoke" : `/${action}`}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(action === "suspend" ? { reason: "Administrative suspension" } : {}),
    });
    if (!response.ok) throw new Error("Administrative action failed.");
    await loadUsers(page);
  }

  if (authorized === false) {
    return (
      <main className="owner-dashboard owner-dashboard-state">
        <div className="m4u-status-card is-error">
          <div className="m4u-status-icon" aria-hidden="true">
            <ShieldCheck size={22} />
          </div>
          <strong>Owner access required</strong>
          <p>Sign in with an owner account to access Movi4u administration.</p>
          <a className="m4u-btn-primary" href={import.meta.env.BASE_URL}>
            <ArrowLeft size={15} aria-hidden="true" />
            <span>Back to app</span>
          </a>
        </div>
      </main>
    );
  }

  if (loading) {
    return (
      <main className="owner-dashboard owner-dashboard-state">
        <div className="detail-loading" role="status">
          <div className="cine-spinner" />
          <span>Loading owner dashboard…</span>
        </div>
      </main>
    );
  }

  if (error) {
    return (
      <main className="owner-dashboard owner-dashboard-state">
        <div className="m4u-status-card is-error" role="alert">
          <div className="m4u-status-icon" aria-hidden="true">
            <AlertTriangle size={22} />
          </div>
          <strong>Could not load dashboard</strong>
          <p>{error}</p>
          <a className="m4u-btn-secondary" href={import.meta.env.BASE_URL}>
            <ArrowLeft size={15} aria-hidden="true" />
            <span>Back to app</span>
          </a>
        </div>
      </main>
    );
  }

  const overview = data.overview || {};
  const cards = [
    { label: "Registered users", value: overview.totalUsers },
    { label: "Indexed media", value: overview.indexedMedia },
    { label: "Telegram channels", value: overview.telegramChannels },
    { label: "Active jobs", value: overview.activeIndexingJobs },
    { label: "Available sources", value: overview.availableMediaSources },
    { label: "Playback records", value: overview.playbackHistoryRecords },
  ];

  const registrationDays = (analytics as { registrations?: unknown[] }).registrations?.length ?? 0;
  const failureDays = (analytics as { playbackFailures?: unknown[] }).playbackFailures?.length ?? 0;

  return (
    <div className="m4u-page-shell">
      <header className="m4u-navbar">
        <div className="m4u-navbar-inner">
          <div className="m4u-navbar-left">
            <a className="m4u-brand" href={import.meta.env.BASE_URL} aria-label="Movi4u home">
              <span className="m4u-brand-mark" aria-hidden="true">
                <Play size={12} fill="currentColor" strokeWidth={0} />
              </span>
              <span className="m4u-brand-word">Movi4u</span>
            </a>
            <span className="owner-nav-badge">
              <ShieldCheck size={13} aria-hidden="true" />
              <span>Admin</span>
            </span>
          </div>
          <div className="m4u-navbar-actions">
            <ThemeToggle />
            <button
              type="button"
              className="m4u-header-pill"
              onClick={() => window.location.assign(import.meta.env.BASE_URL)}
            >
              <ArrowLeft size={16} strokeWidth={1.5} aria-hidden="true" />
              <span className="m4u-hide-mobile">Back to catalog</span>
            </button>
          </div>
        </div>
      </header>

      <main className="owner-dashboard">
        <div className="owner-dashboard-inner">
          <div className="owner-dashboard-header">
            <div>
              <p className="m4u-eyebrow">Administration</p>
              <h1>Owner dashboard</h1>
              <p className="m4u-subtitle">
                Monitor users, catalog indexing, streaming sources, and system health
              </p>
            </div>
          </div>

          <nav className="owner-dashboard-nav" aria-label="Owner dashboard sections">
            {["Overview", "Users", "Media", "Sources", "Analytics", "Jobs", "Failures", "Audit", "Health"].map((section) => (
              <a href={`#${section.toLowerCase()}`} key={section}>{section}</a>
            ))}
          </nav>

          <section id="overview" className="owner-dashboard-section">
            <div className="owner-section-head">
              <h2>Overview</h2>
            </div>
            <div className="owner-stat-grid">
              {cards.map(({ label, value }) => (
                <article className="owner-stat-card" key={label}>
                  <span className="owner-stat-label">{label}</span>
                  <strong>{formatNumber(value)}</strong>
                </article>
              ))}
            </div>
          </section>

          <section id="users" className="owner-dashboard-section">
            <div className="owner-section-head">
              <h2>Users</h2>
              <span className="m4u-count-label">{formatNumber(users.total)} total</span>
            </div>
            <div className="owner-user-tools">
              <div className="owner-input-wrap">
                <Search size={14} aria-hidden="true" />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      setPage(1);
                      void loadUsers(1).catch((caught) => setError(caught.message));
                    }
                  }}
                  placeholder="Search email"
                />
              </div>
              <button
                type="button"
                className="m4u-btn-primary is-compact"
                onClick={() => { setPage(1); void loadUsers(1).catch((caught) => setError(caught.message)); }}
              >
                Search
              </button>
            </div>
            <div className="owner-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Email</th>
                    <th>Role</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {(users.users || []).map((user) => (
                    <tr key={String(user.id)}>
                      <td className="owner-cell-strong">{String(user.email || "")}</td>
                      <td>
                        <span className={`owner-status-pill ${user.role === "owner" ? "is-accent" : ""}`}>
                          {String(user.role || "user")}
                        </span>
                      </td>
                      <td>
                        <span className={`owner-status-pill ${statusTone(user.status || "active")}`}>
                          {String(user.status || "active")}
                        </span>
                      </td>
                      <td>
                        <div className="owner-user-actions">
                          {user.role !== "owner" ? (
                            <>
                              <button
                                type="button"
                                className={user.status === "suspended" ? "" : "is-danger"}
                                onClick={() => void userAction(String(user.id), user.status === "suspended" ? "reactivate" : "suspend").catch((caught) => setError(caught.message))}
                              >
                                {user.status === "suspended" ? "Reactivate" : "Suspend"}
                              </button>
                              <button
                                type="button"
                                onClick={() => void userAction(String(user.id), "sessions/revoke").catch((caught) => setError(caught.message))}
                              >
                                Revoke sessions
                              </button>
                            </>
                          ) : (
                            <span className="owner-muted-cell">—</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="owner-pagination">
              <button type="button" disabled={page <= 1} onClick={() => { const next = page - 1; setPage(next); void loadUsers(next); }}>Previous</button>
              <span className="m4u-page-indicator">{users.page} / {users.totalPages}</span>
              <button type="button" disabled={page >= users.totalPages} onClick={() => { const next = page + 1; setPage(next); void loadUsers(next); }}>Next</button>
            </div>
          </section>

          <div className="owner-two-col">
            <section id="channels" className="owner-info-card">
              <div className="owner-info-card-head">
                <Radio size={16} aria-hidden="true" />
                <h2>Telegram channels</h2>
              </div>
              <p className="owner-info-metric">{formatNumber((data.channels || []).length)}</p>
              <p className="owner-info-sub">configured indexing channels</p>
            </section>

            <section id="analytics" className="owner-info-card">
              <div className="owner-info-card-head">
                <BarChart3 size={16} aria-hidden="true" />
                <h2>Analytics</h2>
              </div>
              <div className="owner-kv-list">
                <div><span>Registration dates recorded</span><strong>{formatNumber(registrationDays)}</strong></div>
                <div><span>Failure dates recorded</span><strong>{formatNumber(failureDays)}</strong></div>
              </div>
            </section>

            <section id="jobs" className="owner-info-card">
              <div className="owner-info-card-head">
                <Cpu size={16} aria-hidden="true" />
                <h2>Indexing jobs &amp; workers</h2>
              </div>
              <p className="owner-info-sub">{formatNumber((data.jobs || []).length)} recent jobs</p>
              <div className="owner-chip-list">
                {workers.length > 0 ? workers.map((worker) => (
                  <span key={String(worker.workerId)} className={`owner-status-pill ${statusTone(worker.status)}`}>
                    {String(worker.workerId)} · {String(worker.status)}
                  </span>
                )) : (
                  <span className="owner-muted-cell">No worker heartbeats reported</span>
                )}
              </div>
            </section>

            <section id="health" className="owner-info-card">
              <div className="owner-info-card-head">
                <Activity size={16} aria-hidden="true" />
                <h2>System health</h2>
              </div>
              <p className="owner-info-sub">
                MongoDB-backed dashboard metrics active. Live bot/indexer heartbeat status requires worker observability.
              </p>
            </section>
          </div>

          <section id="media" className="owner-dashboard-section">
            <div className="owner-section-head">
              <h2>Media catalogue</h2>
              <span className="m4u-count-label">{formatNumber(media.total)} entries</span>
            </div>
            <div className="owner-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Title</th>
                    <th>Year</th>
                    <th>Type</th>
                    <th>Sources</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {(media.media || []).map((item) => (
                    <tr key={String(item.id)}>
                      <td className="owner-cell-strong">{String(item.title || "")}</td>
                      <td>{String(item.releaseYear ?? "—")}</td>
                      <td><span className="owner-status-pill">{String(item.mediaType || "")}</span></td>
                      <td className="owner-cell-mono">{String(item.availableSourceCount ?? 0)} / {String(item.sourceCount ?? 0)}</td>
                      <td>
                        <div className="owner-user-actions">
                          <button
                            type="button"
                            disabled={Boolean(refreshingMediaId)}
                            onClick={() => void refreshSources(item)}
                          >
                            {refreshingMediaId === String(item.id) ? (
                              <span className="cine-spinner owner-refresh-spinner" aria-hidden="true" />
                            ) : (
                              <RefreshCw size={13} aria-hidden="true" />
                            )}
                            <span>{refreshingMediaId === String(item.id) ? "Refreshing…" : "Refresh Sources"}</span>
                          </button>
                          <button type="button" disabled={torrentBusy} onClick={() => void manageTorrents(item)}>
                            Manage torrents
                          </button>
                          <button
                            type="button"
                            disabled={torrentBusy}
                            onClick={() => void discoverTorrentsForMedia(item)}
                            title="Auto-find torrent sources from YTS and Torrentio"
                          >
                            🧲 Find Torrents
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {media.totalPages > 1 ? (
              <div className="owner-pagination">
                <button type="button" disabled={media.page <= 1} onClick={() => void loadMedia(media.page - 1).catch((caught) => setError(caught.message))}>
                  Previous
                </button>
                <span className="m4u-page-indicator">{media.page} / {media.totalPages}</span>
                <button type="button" disabled={media.page >= media.totalPages} onClick={() => void loadMedia(media.page + 1).catch((caught) => setError(caught.message))}>
                  Next
                </button>
              </div>
            ) : null}
            {refreshNotice ? <p className="owner-refresh-notice" role="status">{refreshNotice}</p> : null}
            {torrentMedia ? (
              <div className="owner-torrent-panel">
                <div className="owner-section-head">
                  <h3>Browser torrents · {String(torrentMedia.title || "Media")}</h3>
                  <button type="button" className="owner-torrent-close" onClick={() => setTorrentMedia(null)}>
                    Close
                  </button>
                </div>
                <form className="owner-torrent-search" onSubmit={(event) => void searchArchiveTorrents(event)}>
                  <label>
                    Search Internet Archive public-domain videos
                    <input
                      type="search"
                      minLength={2}
                      maxLength={80}
                      required
                      value={torrentSearchQuery}
                      onChange={(event) => setTorrentSearchQuery(event.target.value)}
                      placeholder="Title"
                    />
                  </label>
                  <button type="submit" disabled={torrentBusy || torrentSearchQuery.trim().length < 2}>
                    {torrentBusy ? "Searching…" : "Search"}
                  </button>
                </form>
                {archiveTorrents.length ? (
                  <div className="owner-torrent-results">
                    {archiveTorrents.map((result) => (
                      <div className="owner-torrent-result" key={result.identifier}>
                        <div>
                          <strong>{result.title}{result.year ? ` (${result.year})` : ""}</strong>
                          <a href={result.itemUrl} target="_blank" rel="noreferrer">
                            Archive.org item
                          </a>
                          <a href={result.licenseUrl} target="_blank" rel="noreferrer">
                            {result.licenseName}
                          </a>
                        </div>
                        <button
                          type="button"
                          disabled={torrentBusy}
                          onClick={() => {
                            setTorrentMagnet(result.magnetUri);
                            setTorrentQuality("Torrent");
                            setTorrentLabel(`Archive.org · ${result.licenseName}`);
                            setTorrentRightsConfirmed(false);
                            setTorrentNotice("Torrent selected. Verify the Archive.org rights record before adding.");
                          }}
                        >
                          Use torrent
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}
                <form className="owner-torrent-form" onSubmit={(event) => void addTorrent(event)}>
                  <label>
                    Magnet link
                    <input
                      type="text"
                      required
                      value={torrentMagnet}
                      onChange={(event) => setTorrentMagnet(event.target.value)}
                      placeholder="magnet:?xt=urn:btih:…"
                    />
                  </label>
                  <label>
                    Quality
                    <input
                      value={torrentQuality}
                      onChange={(event) => setTorrentQuality(event.target.value)}
                      placeholder="1080p"
                    />
                  </label>
                  <label>
                    Label
                    <input
                      value={torrentLabel}
                      onChange={(event) => setTorrentLabel(event.target.value)}
                      placeholder="Optional"
                    />
                  </label>
                  <label className="owner-torrent-attest">
                    <input
                      type="checkbox"
                      checked={torrentRightsConfirmed}
                      onChange={(event) => setTorrentRightsConfirmed(event.target.checked)}
                    />
                    I verified I can share this video.
                  </label>
                  <button type="submit" className="m4u-btn-primary is-compact" disabled={torrentBusy || !torrentRightsConfirmed}>
                    Add torrent
                  </button>
                </form>
                <p className="owner-torrent-note">
                  Search results are limited to Internet Archive items marked CC0 or Public Domain Mark. Verify the item’s rights before publishing. Playback connects viewers directly to peers; their IP addresses are visible to peers.
                </p>
                {torrentBusy && !torrentSources.length ? <p className="owner-muted-cell">Loading browser torrents…</p> : null}
                {torrentSources.length ? (
                  <div className="owner-table-wrap">
                    <table>
                      <thead>
                        <tr><th>Quality</th><th>Label</th><th>Listing</th><th>Actions</th></tr>
                      </thead>
                      <tbody>
                        {torrentSources.map((source) => (
                          <tr key={source.id}>
                            <td className="owner-cell-mono">{source.quality || "Torrent"}</td>
                            <td>{source.label || "—"}</td>
                            <td>
                              <span className={`owner-status-pill ${source.isActive === false ? "is-danger" : "is-ok"}`}>
                                {source.isActive === false ? "hidden" : "listed"}
                              </span>
                            </td>
                            <td>
                              <div className="owner-user-actions">
                                <button type="button" disabled={torrentBusy} onClick={() => void updateTorrent(source)}>
                                  {source.isActive === false ? "Publish" : "Hide"}
                                </button>
                                <button type="button" className="is-danger" disabled={torrentBusy} onClick={() => void updateTorrent(source, true)}>
                                  Remove
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
                {torrentNotice ? <p className="owner-refresh-notice" role="status">{torrentNotice}</p> : null}
              </div>
            ) : null}
          </section>

          <section id="sources" className="owner-dashboard-section">
            <div className="owner-section-head">
              <h2>Media sources</h2>
              <span className="m4u-count-label">{formatNumber(sources.total)} total</span>
            </div>
            <div className="owner-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Media</th>
                    <th>Type</th>
                    <th>Status</th>
                    <th>Last checked</th>
                  </tr>
                </thead>
                <tbody>
                  {(sources.sources || []).map((source) => (
                    <tr key={String(source.id)}>
                      <td className="owner-cell-strong">{String(source.mediaTitle || source.mediaId || "")}</td>
                      <td className="owner-cell-mono">{String(source.sourceType || source.provider || "")}</td>
                      <td>
                        <span className={`owner-status-pill ${statusTone(source.status)}`}>
                          {String(source.status || "unknown")}
                        </span>
                      </td>
                      <td>{source.lastCheckedAt ? new Date(String(source.lastCheckedAt)).toLocaleString() : "Unknown"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section id="failures" className="owner-dashboard-section">
            <div className="owner-section-head">
              <h2>Playback failures</h2>
              <div className="owner-chip-list">
                {failures.summary?.length ? failures.summary.map((item) => (
                  <span key={String(item.category)} className="owner-status-pill is-warn">
                    {String(item.category)}: {formatNumber(item.count)}
                  </span>
                )) : (
                  <span className="owner-muted-cell">No recorded failures</span>
                )}
              </div>
            </div>
            <div className="owner-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Category</th>
                    <th>Media</th>
                    <th>Time</th>
                  </tr>
                </thead>
                <tbody>
                  {(failures.failures || []).map((failure) => (
                    <tr key={String(failure.id)}>
                      <td><span className="owner-status-pill is-danger">{String(failure.category || "")}</span></td>
                      <td className="owner-cell-mono">{String(failure.mediaId || "")}</td>
                      <td>{failure.createdAt ? new Date(String(failure.createdAt)).toLocaleString() : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section id="audit" className="owner-dashboard-section">
            <div className="owner-section-head">
              <h2>Administrative audit</h2>
              <span className="m4u-count-label">{formatNumber(audit.total)} logs</span>
            </div>
            <div className="owner-audit-tools">
              <input value={auditFilters.action} onChange={(event) => setAuditFilters((current) => ({ ...current, action: event.target.value }))} placeholder="Action" />
              <input value={auditFilters.actorId} onChange={(event) => setAuditFilters((current) => ({ ...current, actorId: event.target.value }))} placeholder="Actor ID" />
              <input value={auditFilters.targetType} onChange={(event) => setAuditFilters((current) => ({ ...current, targetType: event.target.value }))} placeholder="Target type" />
              <input type="date" value={auditFilters.from} onChange={(event) => setAuditFilters((current) => ({ ...current, from: event.target.value }))} aria-label="From date" />
              <input type="date" value={auditFilters.to} onChange={(event) => setAuditFilters((current) => ({ ...current, to: event.target.value }))} aria-label="To date" />
              <button
                type="button"
                className="m4u-btn-secondary is-compact"
                onClick={() => { setAuditPage(1); void loadAudit(1).catch((caught) => setError(caught.message)); }}
              >
                Filter
              </button>
            </div>
            <div className="owner-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Actor</th>
                    <th>Action</th>
                    <th>Target</th>
                    <th>Outcome</th>
                  </tr>
                </thead>
                <tbody>
                  {(audit.logs || []).map((log) => (
                    <tr key={String(log.id)}>
                      <td>{log.createdAt ? new Date(String(log.createdAt)).toLocaleString() : "—"}</td>
                      <td>{String(log.actorId || "")}</td>
                      <td className="owner-cell-mono">{String(log.action || "")}</td>
                      <td>{String(log.targetType || "")} {String(log.targetId || "")}</td>
                      <td>
                        <span className={`owner-status-pill ${statusTone(log.outcome)}`}>
                          {String(log.outcome || "—")}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="owner-pagination">
              <button type="button" disabled={audit.page <= 1} onClick={() => { const next = audit.page - 1; setAuditPage(next); void loadAudit(next); }}>Previous</button>
              <span className="m4u-page-indicator">{audit.page} / {audit.totalPages}</span>
              <button type="button" disabled={audit.page >= audit.totalPages} onClick={() => { const next = audit.page + 1; setAuditPage(next); void loadAudit(next); }}>Next</button>
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
