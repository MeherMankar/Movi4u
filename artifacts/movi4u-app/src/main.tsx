import { createRoot } from "react-dom/client";
import { lazy, Suspense } from "react";
import { Route, Router, Switch } from "wouter";
import App from "./App";
import { readTheme } from "./components/ThemeToggle";
import "./index.css";

const MovieDetail = lazy(() => import("./components/MovieDetail"));
const TvDetail = lazy(() => import("./components/TvDetail"));
const SeasonEpisodes = lazy(() => import("./components/SeasonEpisodes"));
const OwnerDashboard = lazy(() => import("./components/OwnerDashboard"));

readTheme();

const RouteFallback = (
  <div className="m4u-route-fallback" role="status">
    <div className="cine-spinner" />
  </div>
);

createRoot(document.getElementById("root")!).render(
  <Router>
    <Switch>
      <Route path="/movie/:id">
        <Suspense fallback={RouteFallback}>
          <MovieDetail />
        </Suspense>
      </Route>
      <Route path="/tv/:id/season/:seasonNumber">
        <Suspense fallback={RouteFallback}>
          <SeasonEpisodes />
        </Suspense>
      </Route>
      <Route path="/tv/:id">
        <Suspense fallback={RouteFallback}>
          <TvDetail />
        </Suspense>
      </Route>
      <Route path="/owner">
        <Suspense fallback={RouteFallback}>
          <OwnerDashboard />
        </Suspense>
      </Route>
      <Route>
        <App />
      </Route>
    </Switch>
  </Router>,
);
