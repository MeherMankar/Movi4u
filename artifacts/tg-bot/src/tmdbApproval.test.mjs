import test from "node:test";
import assert from "node:assert/strict";
import { findTmdbApproval, scoreTmdbTitle } from "./tmdbApproval.mjs";

test("requires a close title match instead of accepting arbitrary TMDB results", () => {
  assert.equal(scoreTmdbTitle("Malena", { title: "Malèna" }), 1);
  assert.equal(scoreTmdbTitle("நாயகன்", { title: "நாயகன்" }), 1);
  assert.equal(scoreTmdbTitle("Secret of Kalinga", { title: "The Secret of Kalinga" }), 0.9);
  assert.equal(scoreTmdbTitle("-12-1814-19-50", { title: "The 50" }), 0);
  assert.equal(scoreTmdbTitle("Malena", { title: "Malena Returns" }), 0);
});

test("selects only TMDB results matching the expected title and year", async () => {
  const response = {
    ok: true,
    json: async () => ({
      results: [
        { id: 1, title: "Malena Returns", release_date: "2020-01-01" },
        { id: 2, title: "Malèna", release_date: "2000-03-16" },
      ],
    }),
  };
  const match = await findTmdbApproval("Malena", {
    year: 2000,
    apiKey: "test",
    fetchImpl: async () => response,
  });
  assert.equal(match.hit.id, 2);
  assert.equal(match.type, "movie");
});

test("returns no approval for unmatched titles and propagates TMDB outages", async () => {
  const unmatched = await findTmdbApproval("12 1814 19 50", {
    apiKey: "test",
    fetchImpl: async () => ({ ok: true, json: async () => ({ results: [{ title: "The 50" }] }) }),
  });
  assert.equal(unmatched, null);

  await assert.rejects(findTmdbApproval("Malena", {
    apiKey: "test",
    fetchImpl: async () => ({ ok: false, status: 503 }),
  }), /TMDB lookup failed/);
});
