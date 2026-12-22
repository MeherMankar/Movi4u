import test from "node:test";
import assert from "node:assert/strict";
import { scoreTmdbTitle, selectTmdbMatch } from "./tmdbMatch";

test("requires a close TMDB title match", () => {
  assert.equal(scoreTmdbTitle("Malena", { id: 1, title: "Malèna" }), 1);
  assert.equal(scoreTmdbTitle("Chiranjeevis Megaverse", { id: 6, name: "Chiranjeevi's Megaverse" }), 1);
  assert.equal(scoreTmdbTitle("நாயகன்", { id: 5, title: "நாயகன்" }), 1);
  assert.equal(scoreTmdbTitle("Secret of Kalinga", { id: 2, title: "The Secret of Kalinga" }), 0.9);
  assert.equal(scoreTmdbTitle("-12-1814-19-50", { id: 3, title: "The 50" }), 0);
  assert.equal(scoreTmdbTitle("Malena", { id: 4, title: "Malena Returns" }), 0);
});

test("selects only a title match with a compatible release year", () => {
  const selected = selectTmdbMatch([
    { id: 1, title: "Malena", release_date: "2020-01-01" },
    { id: 2, title: "Malèna", release_date: "2000-03-16" },
  ], "Malena", "movie", 2000);
  assert.equal(selected?.id, 2);
});
