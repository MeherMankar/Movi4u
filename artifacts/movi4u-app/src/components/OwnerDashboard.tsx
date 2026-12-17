import { useEffect, useState } from "react";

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

function csrfToken() {
  return document.cookie.split("; ").find((entry) => entry.startsWith("movi4u_csrf="))?.slice("movi4u_csrf=".length) || "";
}

async function api(path: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers);
  if (options.method && options.method !== "GET") headers.set("X-CSRF-Token", csrfToken());
  return fetch(`/api${path}`, { ...options, credentials: "include", headers });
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

  async function userAction(id: string, action: "suspend" | "reactivate" | "sessions/revoke") {
    const response = await api(`/owner/users/${encodeURIComponent(id)}${action === "sessions/revoke" ? "/sessions/revoke" : `/${action}`}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(action === "suspend" ? { reason: "Administrative suspension" } : {}),
    });
    if (!response.ok) throw new Error("Administrative action failed.");
    await loadUsers(page);
  }

  if (authorized === false) return <main className="owner-dashboard owner-dashboard-state">Owner access required.</main>;
  if (loading) return <main className="owner-dashboard owner-dashboard-state">Loading owner dashboard...</main>;
  if (error) return <main className="owner-dashboard owner-dashboard-state">{error}</main>;

  const overview = data.overview || {};
  const cards = [
    ["Registered users", overview.totalUsers],
    ["Indexed media", overview.indexedMedia],
    ["Telegram channels", overview.telegramChannels],
    ["Active jobs", overview.activeIndexingJobs],
    ["Available sources", overview.availableMediaSources],
    ["Playback records", overview.playbackHistoryRecords],
  ];

  return (
    <main className="owner-dashboard">
      <header className="owner-dashboard-header">
        <div>
          <p className="owner-dashboard-kicker">Movi4u administration</p>
          <h1>Owner dashboard</h1>
        </div>
        <button type="button" onClick={() => window.location.assign(import.meta.env.BASE_URL)}>Back to app</button>
      </header>
      <nav className="owner-dashboard-nav" aria-label="Owner dashboard sections">
        {["Overview", "Users", "Analytics", "Media", "Channels", "Jobs", "Sources", "Health"].map((section) => (
          <a href={`#${section.toLowerCase()}`} key={section}>{section}</a>
        ))}
      </nav>
      <section id="overview" className="owner-dashboard-section">
        <h2>Overview</h2>
        <div className="owner-stat-grid">
          {cards.map(([label, value]) => (
            <article className="owner-stat-card" key={String(label)}>
              <span>{String(label)}</span>
              <strong>{String(value ?? "—")}</strong>
            </article>
          ))}
        </div>
      </section>
      <section id="users" className="owner-dashboard-section">
        <h2>Users</h2>
        <div className="owner-user-tools">
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search account email" />
          <button type="button" onClick={() => { setPage(1); void loadUsers(1).catch((caught) => setError(caught.message)); }}>Search</button>
        </div>
        <div className="owner-table-wrap">
          <table>
            <thead><tr><th>Email</th><th>Role</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              {(users.users || []).map((user) => (
                <tr key={String(user.id)}>
                  <td>{String(user.email || "")}</td>
                  <td>{String(user.role || "")}</td>
                  <td>{String(user.status || "active")}</td>
                  <td className="owner-user-actions">
                    {user.role !== "owner" && (
                      <>
                        <button type="button" onClick={() => void userAction(String(user.id), user.status === "suspended" ? "reactivate" : "suspend").catch((caught) => setError(caught.message))}>
                          {user.status === "suspended" ? "Reactivate" : "Suspend"}
                        </button>
                        <button type="button" onClick={() => void userAction(String(user.id), "sessions/revoke").catch((caught) => setError(caught.message))}>Revoke sessions</button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="owner-pagination">
          <button type="button" disabled={page <= 1} onClick={() => { const next = page - 1; setPage(next); void loadUsers(next); }}>Previous</button>
          <span>{users.page} / {users.totalPages}</span>
          <button type="button" disabled={page >= users.totalPages} onClick={() => { const next = page + 1; setPage(next); void loadUsers(next); }}>Next</button>
        </div>
      </section>
      <section id="channels" className="owner-dashboard-section">
        <h2>Telegram channels</h2>
        <p>{(data.channels || []).length} configured channels</p>
      </section>
      <section id="media" className="owner-dashboard-section">
        <h2>Media catalogue</h2>
        <div className="owner-table-wrap">
          <table>
            <thead><tr><th>Title</th><th>Year</th><th>Type</th><th>Sources</th></tr></thead>
            <tbody>{(media.media || []).map((item) => (
              <tr key={String(item.id)}><td>{String(item.title || "")}</td><td>{String(item.releaseYear ?? "")}</td><td>{String(item.mediaType || "")}</td><td>{String(item.availableSourceCount ?? 0)} / {String(item.sourceCount ?? 0)}</td></tr>
            ))}</tbody>
          </table>
        </div>
      </section>
      <section id="sources" className="owner-dashboard-section">
        <h2>Media sources</h2>
        <div className="owner-table-wrap">
          <table>
            <thead><tr><th>Media</th><th>Type</th><th>Status</th><th>Last checked</th></tr></thead>
            <tbody>{(sources.sources || []).map((source) => (
              <tr key={String(source.id)}><td>{String(source.mediaTitle || source.mediaId || "")}</td><td>{String(source.sourceType || source.provider || "")}</td><td>{String(source.status || "")}</td><td>{source.lastCheckedAt ? new Date(String(source.lastCheckedAt)).toLocaleString() : "Unknown"}</td></tr>
            ))}</tbody>
          </table>
        </div>
      </section>
      <section id="analytics" className="owner-dashboard-section">
        <h2>Analytics</h2>
        <p>Registrations: {String((analytics as { registrations?: unknown[] }).registrations?.length ?? 0)} recorded dates · Playback failures: {String((analytics as { playbackFailures?: unknown[] }).playbackFailures?.length ?? 0)} recorded dates</p>
      </section>
      <section id="jobs" className="owner-dashboard-section">
        <h2>Indexing jobs</h2>
        <p>{(data.jobs || []).length} recent jobs · Workers: {workers.map((worker) => `${String(worker.workerId)} (${String(worker.status)})`).join(", ") || "Unknown"}</p>
      </section>
      <section className="owner-dashboard-section">
        <h2>Playback failures</h2>
        <p>{failures.summary?.map((item) => `${String(item.category)}: ${String(item.count)}`).join(" · ") || "No recorded failures"}</p>
        <div className="owner-table-wrap">
          <table>
            <thead><tr><th>Category</th><th>Media</th><th>Time</th></tr></thead>
            <tbody>{(failures.failures || []).map((failure) => (
              <tr key={String(failure.id)}><td>{String(failure.category || "")}</td><td>{String(failure.mediaId || "")}</td><td>{failure.createdAt ? new Date(String(failure.createdAt)).toLocaleString() : ""}</td></tr>
            ))}</tbody>
          </table>
        </div>
      </section>
      <section className="owner-dashboard-section">
        <h2>Administrative audit</h2>
        <div className="owner-audit-tools">
          <input value={auditFilters.action} onChange={(event) => setAuditFilters((current) => ({ ...current, action: event.target.value }))} placeholder="Action" />
          <input value={auditFilters.actorId} onChange={(event) => setAuditFilters((current) => ({ ...current, actorId: event.target.value }))} placeholder="Actor ID" />
          <input value={auditFilters.targetType} onChange={(event) => setAuditFilters((current) => ({ ...current, targetType: event.target.value }))} placeholder="Target type" />
          <input type="date" value={auditFilters.from} onChange={(event) => setAuditFilters((current) => ({ ...current, from: event.target.value }))} />
          <input type="date" value={auditFilters.to} onChange={(event) => setAuditFilters((current) => ({ ...current, to: event.target.value }))} />
          <button type="button" onClick={() => { setAuditPage(1); void loadAudit(1).catch((caught) => setError(caught.message)); }}>Filter</button>
        </div>
        <div className="owner-table-wrap">
          <table>
            <thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Target</th><th>Outcome</th></tr></thead>
            <tbody>{(audit.logs || []).map((log) => (
              <tr key={String(log.id)}><td>{log.createdAt ? new Date(String(log.createdAt)).toLocaleString() : ""}</td><td>{String(log.actorId || "")}</td><td>{String(log.action || "")}</td><td>{String(log.targetType || "")} {String(log.targetId || "")}</td><td>{String(log.outcome || "")}</td></tr>
            ))}</tbody>
          </table>
        </div>
        <div className="owner-pagination">
          <button type="button" disabled={audit.page <= 1} onClick={() => { const next = audit.page - 1; setAuditPage(next); void loadAudit(next); }}>Previous</button>
          <span>{audit.page} / {audit.totalPages}</span>
          <button type="button" disabled={audit.page >= audit.totalPages} onClick={() => { const next = audit.page + 1; setAuditPage(next); void loadAudit(next); }}>Next</button>
        </div>
      </section>
      <section id="health" className="owner-dashboard-section">
        <h2>System health</h2>
        <p>MongoDB-backed dashboard metrics; live bot/indexer heartbeat status requires worker observability.</p>
      </section>
    </main>
  );
}
