import { useEffect, useRef, useState, type FormEvent } from "react";
import { LogIn, LogOut, ShieldCheck, UserRound, X } from "lucide-react";

type AuthUser = { id: string; email: string; role: "owner" | "user" } | null;

function csrfToken() {
  return document.cookie
    .split("; ")
    .find((entry) => entry.startsWith("movi4u_csrf="))
    ?.slice("movi4u_csrf=".length) || "";
}

async function authRequest(path: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers);
  if (options.method && options.method !== "GET" && csrfToken()) {
    headers.set("X-CSRF-Token", csrfToken());
  }
  return fetch(`/api${path}`, {
    ...options,
    credentials: "include",
    headers,
  });
}

export default function AuthBar({
  variant = "rail",
  onAuthenticated,
}: {
  variant?: "rail" | "player";
  onAuthenticated?: () => void;
}) {
  const [user, setUser] = useState<AuthUser>(null);
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [channels, setChannels] = useState<Array<Record<string, unknown>>>([]);
  const [jobs, setJobs] = useState<Array<Record<string, unknown>>>([]);
  const [channelId, setChannelId] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);

  async function refreshIndexing() {
    const [channelResponse, jobResponse] = await Promise.all([
      authRequest("/channels"),
      authRequest("/indexing/jobs"),
    ]);
    if (channelResponse.ok) setChannels((await channelResponse.json()).channels || []);
    if (jobResponse.ok) setJobs((await jobResponse.json()).jobs || []);
  }

  async function addChannel(event: FormEvent) {
    event.preventDefault();
    if (!channelId.trim()) return;
    const response = await authRequest("/channels", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ telegramChatId: channelId.trim(), title: `Telegram ${channelId.trim()}` }),
    });
    if (response.ok) {
      setChannelId("");
      await refreshIndexing();
    }
  }

  async function channelAction(id: string, action: "enable" | "disable" | "remove") {
    if (action === "remove") {
      await authRequest(`/channels/${encodeURIComponent(id)}`, { method: "DELETE" });
    } else {
      await authRequest(`/channels/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: action === "enable" }),
      });
    }
    await refreshIndexing();
  }

  async function jobAction(id: string, action: "pause" | "resume" | "cancel") {
    await authRequest(`/indexing/jobs/${encodeURIComponent(id)}/${action}`, { method: "POST" });
    await refreshIndexing();
  }

  async function refreshUser() {
    try {
      const response = await authRequest("/auth/me");
      if (!response.ok) {
        setUser(null);
        return;
      }
      const data = await response.json();
      setUser(data.user || null);
    } catch {
      setUser(null);
    }
  }

  useEffect(() => {
    void refreshUser();
    const interval = window.setInterval(() => void refreshUser(), 5 * 60 * 1000);
    const onFocus = () => void refreshUser();
    const onVisibility = () => {
      if (document.visibilityState === "visible") void refreshUser();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  useEffect(() => {
    if (panelOpen && user?.role === "owner") void refreshIndexing();
  }, [panelOpen, user]);

  useEffect(() => {
    if (!open && !panelOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
        setPanelOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        setPanelOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, panelOpen]);

  async function login(event: FormEvent) {
    event.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      const response = await authRequest("/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        setError(data.error || "Login failed.");
        return;
      }
      const data = await response.json();
      setUser(data.user);
      setPassword("");
      setOpen(false);
      onAuthenticated?.();
    } finally {
      setSubmitting(false);
    }
  }

  async function logout() {
    await authRequest("/auth/logout", { method: "POST" });
    setUser(null);
    setPanelOpen(false);
  }

  return (
    <div className={`auth-bar auth-bar--${variant}`} ref={containerRef}>
      {user ? (
        <div className="auth-actions">
          {user.role === "owner" && (
            <button
              type="button"
              className={`m4u-header-pill${panelOpen ? " is-active" : ""}`}
              title="Owner console"
              aria-label="Open owner panel"
              aria-expanded={panelOpen}
              onClick={() => setPanelOpen((value) => !value)}
            >
              <ShieldCheck size={16} strokeWidth={1.5} aria-hidden="true" />
              <span className="m4u-hide-mobile">Owner</span>
            </button>
          )}
          <button
            type="button"
            className="m4u-header-pill"
            title={`Signed in as ${user.email} · Log out`}
            aria-label="Log out"
            onClick={logout}
          >
            <LogOut size={16} strokeWidth={1.5} aria-hidden="true" />
            <span className="m4u-hide-mobile">Sign out</span>
          </button>
        </div>
      ) : (
        <button
          type="button"
          className={`m4u-header-pill${open ? " is-active" : ""}`}
          title="Sign in"
          aria-label="Login"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <UserRound size={16} strokeWidth={1.5} aria-hidden="true" />
          <span className="m4u-hide-mobile">Sign in</span>
        </button>
      )}

      {open && !user && (
        <form className="auth-popover" onSubmit={login} aria-label="Account sign in">
          <div className="auth-popover-header">
            <div className="auth-popover-title">
              <LogIn size={15} aria-hidden="true" />
              <span>Sign in to Movi4u</span>
            </div>
            <button
              type="button"
              className="auth-popover-close"
              onClick={() => setOpen(false)}
              aria-label="Close sign in"
            >
              <X size={14} />
            </button>
          </div>
          <label className="auth-field">
            <span>Email</span>
            <input
              aria-label="Email"
              type="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
            />
          </label>
          <label className="auth-field">
            <span>Password</span>
            <input
              aria-label="Password"
              type="password"
              required
              minLength={8}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="••••••••"
            />
          </label>
          {error && <div className="auth-error" role="alert">{error}</div>}
          <button type="submit" className="auth-submit-btn" disabled={submitting}>
            {submitting ? "Signing in…" : "Sign in"}
          </button>
        </form>
      )}

      {panelOpen && user?.role === "owner" && (
        <div className="owner-panel" role="dialog" aria-label="Telegram Indexing">
          <div className="auth-popover-header">
            <div className="auth-popover-title">
              <ShieldCheck size={15} aria-hidden="true" />
              <span>Telegram Indexing</span>
            </div>
              <button type="button" className="owner-dashboard-link" onClick={() => window.location.assign(`${import.meta.env.BASE_URL}owner`)}>
                Full dashboard
              </button>
            <button
              type="button"
              className="auth-popover-close"
              onClick={() => setPanelOpen(false)}
              aria-label="Close owner panel"
            >
              <X size={14} />
            </button>
          </div>
          <form onSubmit={addChannel} className="owner-channel-form">
            <input
              aria-label="Telegram channel ID"
              value={channelId}
              onChange={(event) => setChannelId(event.target.value)}
              placeholder="-1001234567890"
            />
            <button type="submit" className="owner-add-btn">Add</button>
          </form>
          <div>
            <div className="owner-panel-label">Channels ({channels.length})</div>
            {channels.length === 0 ? (
              <p className="owner-empty-note">No channels registered yet</p>
            ) : (
              channels.map((channel) => {
                const id = String(channel.id);
                const enabled = channel.enabled !== false;
                return (
                  <div key={id} className="owner-panel-row">
                    <span className="owner-row-title">
                      {String(channel.title || channel.telegramChannelId || id)}
                    </span>
                    <div className="owner-panel-row-actions">
                      <button type="button" onClick={() => channelAction(id, enabled ? "disable" : "enable")}>
                        {enabled ? "Disable" : "Enable"}
                      </button>
                      <button type="button" className="is-danger" onClick={() => channelAction(id, "remove")}>
                        Remove
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
          <div>
            <div className="owner-panel-label">Indexing Jobs ({jobs.length})</div>
            {jobs.length === 0 ? (
              <p className="owner-empty-note">No active or recent jobs</p>
            ) : (
              jobs.map((job) => {
                const id = String(job.id);
                const status = String(job.status || "queued");
                return (
                  <div key={id} className="owner-job-row">
                    <div className="owner-job-meta">
                      <span className={`owner-status-dot is-${status}`} />
                      <strong>{status}</strong>
                      <span>· {String(job.discoveredMediaCount || 0)} media · {String(job.totalProcessedMessages || 0)} msgs</span>
                    </div>
                    {status !== "completed" && status !== "failed" && (
                      <div className="owner-panel-row-actions">
                        <button type="button" onClick={() => jobAction(id, status === "paused" ? "resume" : "pause")}>
                          {status === "paused" ? "Resume" : "Pause"}
                        </button>
                        <button type="button" className="is-danger" onClick={() => jobAction(id, "cancel")}>
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
