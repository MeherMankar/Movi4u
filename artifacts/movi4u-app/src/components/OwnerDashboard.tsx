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
        const [dashboard, usersResponse] = await Promise.all([
          api("/owner/dashboard"),
          api("/owner/users?page=1&limit=20"),
        ]);
        if (!dashboard.ok || !usersResponse.ok) throw new Error("Could not load dashboard data.");
        setData(await dashboard.json());
        setUsers(await usersResponse.json());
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
      <section id="jobs" className="owner-dashboard-section">
        <h2>Indexing jobs</h2>
        <p>{(data.jobs || []).length} recent jobs</p>
      </section>
      <section id="health" className="owner-dashboard-section">
        <h2>System health</h2>
        <p>MongoDB-backed dashboard metrics; live bot/indexer heartbeat status requires worker observability.</p>
      </section>
    </main>
  );
}
