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

  useEffect(() => {
    authRequest("/auth/me").then(async (response) => {
      if (!response.ok) return;
      const data = await response.json();
      setUser(data.user || null);
    }).catch(() => {});
  }, []);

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
        <button type="button" onClick={logout} style={{ border: 0, borderRadius: 8, padding: "8px 10px", background: "rgba(0,0,0,.75)" }}>
          {user.role === "owner" ? "Owner" : "Account"} · Logout
        </button>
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
    </div>
  );
}
