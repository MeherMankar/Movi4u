import { useEffect, useState, type FormEvent } from "react";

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

export default function AuthBar() {
  const [user, setUser] = useState<AuthUser>(null);
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [panelOpen, setPanelOpen] = useState(false);
  const [channels, setChannels] = useState<Array<Record<string, unknown>>>([]);
  const [jobs, setJobs] = useState<Array<Record<string, unknown>>>([]);
  const [channelId, setChannelId] = useState("");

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
    const response = await authRequest("/channels", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ telegramChatId: channelId, title: `Telegram ${channelId}` }),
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

  useEffect(() => {
    authRequest("/auth/me").then(async (response) => {
      if (!response.ok) return;
      const data = await response.json();
      setUser(data.user || null);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    if (panelOpen && user?.role === "owner") void refreshIndexing();
  }, [panelOpen, user]);

  async function login(event: FormEvent) {
    event.preventDefault();
    setError("");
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
  }

  async function logout() {
    await authRequest("/auth/logout", { method: "POST" });
    setUser(null);
  }

  return (
    <div style={{ position: "fixed", right: 12, top: 12, zIndex: 10000, color: "white", fontFamily: "system-ui" }}>
      {user ? (
        <div style={{ display: "flex", gap: 6 }}>
          {user.role === "owner" && (
            <button type="button" onClick={() => setPanelOpen((value) => !value)} style={{ border: 0, borderRadius: 8, padding: "8px 10px", background: "rgba(0,0,0,.75)" }}>
              Indexing
            </button>
          )}
          <button type="button" onClick={logout} style={{ border: 0, borderRadius: 8, padding: "8px 10px", background: "rgba(0,0,0,.75)" }}>
            {user.role === "owner" ? "Owner" : "Account"} · Logout
          </button>
        </div>
      ) : (
        <button type="button" onClick={() => setOpen((value) => !value)} style={{ border: 0, borderRadius: 8, padding: "8px 10px", background: "rgba(0,0,0,.75)" }}>
          Login
        </button>
      )}
      {open && !user && (
        <form onSubmit={login} style={{ marginTop: 8, width: 260, display: "grid", gap: 8, padding: 12, borderRadius: 10, background: "rgba(0,0,0,.92)" }}>
          <input aria-label="Email" type="email" required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="Email" style={{ padding: 8 }} />
          <input aria-label="Password" type="password" required minLength={8} value={password} onChange={(event) => setPassword(event.target.value)} placeholder="Password" style={{ padding: 8 }} />
          {error && <div style={{ color: "#ff8a8a", fontSize: 12 }}>{error}</div>}
          <button type="submit" style={{ padding: "8px", borderRadius: 6, border: 0 }}>Sign in</button>
        </form>
      )}
      {panelOpen && user?.role === "owner" && (
        <div style={{ marginTop: 8, width: 320, maxHeight: "70vh", overflow: "auto", display: "grid", gap: 10, padding: 12, borderRadius: 10, background: "rgba(0,0,0,.92)" }}>
          <strong>Telegram Indexing</strong>
          <form onSubmit={addChannel} style={{ display: "flex", gap: 6 }}>
            <input aria-label="Telegram channel ID" value={channelId} onChange={(event) => setChannelId(event.target.value)} placeholder="-1001234567890" style={{ minWidth: 0, flex: 1, padding: 8 }} />
            <button type="submit" style={{ padding: "8px", borderRadius: 6, border: 0 }}>Add</button>
          </form>
          <div>
            <div style={{ fontSize: 12, opacity: 0.75, marginBottom: 6 }}>Channels</div>
            {channels.map((channel) => {
              const id = String(channel.id);
              const enabled = channel.enabled !== false;
              return (
                <div key={id} style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 6, borderTop: "1px solid rgba(255,255,255,.12)", paddingTop: 8, marginTop: 8 }}>
                  <span>{String(channel.title || channel.telegramChannelId || id)}</span>
                  <div style={{ display: "flex", gap: 4 }}>
                    <button type="button" onClick={() => channelAction(id, enabled ? "disable" : "enable")} style={{ fontSize: 11 }}>{enabled ? "Disable" : "Enable"}</button>
                    <button type="button" onClick={() => channelAction(id, "remove")} style={{ fontSize: 11 }}>Remove</button>
                  </div>
                </div>
              );
            })}
          </div>
          <div>
            <div style={{ fontSize: 12, opacity: 0.75, marginBottom: 6 }}>Jobs</div>
            {jobs.map((job) => {
              const id = String(job.id);
              const status = String(job.status || "queued");
              return (
                <div key={id} style={{ borderTop: "1px solid rgba(255,255,255,.12)", paddingTop: 8, marginTop: 8 }}>
                  <div>{status} · {String(job.discoveredMediaCount || 0)} media · {String(job.totalProcessedMessages || 0)} processed</div>
                  {status !== "completed" && status !== "failed" && (
                    <div style={{ display: "flex", gap: 4, marginTop: 6 }}>
                      <button type="button" onClick={() => jobAction(id, status === "paused" ? "resume" : "pause")} style={{ fontSize: 11 }}>{status === "paused" ? "Resume" : "Pause"}</button>
                      <button type="button" onClick={() => jobAction(id, "cancel")} style={{ fontSize: 11 }}>Cancel</button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
