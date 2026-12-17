import { createRoot } from "react-dom/client";
import App from "./App";
import AuthBar from "./components/AuthBar";
import { Route, Switch, Router } from "wouter";
import { lazy, Suspense } from "react";
const MovieDetail = lazy(() => import("./components/MovieDetail"));
const TvDetail = lazy(() => import("./components/TvDetail"));
const SeasonEpisodes = lazy(() => import("./components/SeasonEpisodes"));
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <>
    <AuthBar />
    <Router>
      <Switch>
        <Route path="/movie/:id"><Suspense fallback={<div className="detail-loading">Loading…</div>}><MovieDetail /></Suspense></Route>
        <Route path="/tv/:id/season/:seasonNumber"><Suspense fallback={<div className="detail-loading">Loading…</div>}><SeasonEpisodes /></Suspense></Route>
        <Route path="/tv/:id"><Suspense fallback={<div className="detail-loading">Loading…</div>}><TvDetail /></Suspense></Route>
        <Route><App /></Route>
      </Switch>
    </Router>
  </>,
);
