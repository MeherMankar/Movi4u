import { AlertCircle, ArrowLeft } from "lucide-react";
import Navbar from "../components/Navbar";

export default function NotFound() {
  return (
    <div className="m4u-page-shell">
      <Navbar />
      <main className="detail-shell">
        <div className="m4u-status-card" style={{ maxWidth: 480, margin: "64px auto" }}>
          <AlertCircle size={32} style={{ color: "var(--mov-accent-ink)", margin: "0 auto" }} />
          <strong>404 — Page not found</strong>
          <p>The page you requested does not exist or has been moved</p>
          <a className="m4u-btn-primary" href={import.meta.env.BASE_URL}>
            <ArrowLeft size={16} strokeWidth={1.5} aria-hidden="true" />
            <span>Back to catalog</span>
          </a>
        </div>
      </main>
    </div>
  );
}
