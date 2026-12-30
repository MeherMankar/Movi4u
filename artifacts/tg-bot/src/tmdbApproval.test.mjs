import test from "node:test";
import assert from "node:assert/strict";
import { findTmdbApproval, scoreTmdbTitle } from "./tmdbApproval.mjs";

process.env.IMDBKIT_ENABLED = "false";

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

test("approves a unique exact-year subtitle title-prefix match", async () => {
  const match = await findTmdbApproval("Ramayana", {
    year: 2026,
    apiKey: "test",
    imdbKitEnabled: false,
    fetchImpl: async (rawUrl) => {
      const url = new URL(rawUrl);
      return {
        ok: true,
        json: async () => ({
          results: url.pathname.endsWith("/search/movie")
            ? [{ id: 656908, title: "Ramayana: Rise of a Legend", release_date: "2026-11-05" }]
            : [],
        }),
      };
    },
  });
  assert.equal(match?.hit.id, 656908);
  assert.equal(match?.type, "movie");
});

test("does not approve an ambiguous or wrong-year title-prefix match", async () => {
  const ambiguous = await findTmdbApproval("Ramayana", {
    year: 2026,
    apiKey: "test",
    imdbKitEnabled: false,
    fetchImpl: async (rawUrl) => {
      const url = new URL(rawUrl);
      return {
        ok: true,
        json: async () => ({
          results: url.pathname.endsWith("/search/movie")
            ? [
              { id: 1, title: "Ramayana: Rise of a Legend", release_date: "2026-11-05" },
              { id: 2, title: "Ramayana: Another Legend", release_date: "2026-10-01" },
            ]
            : [],
        }),
      };
    },
  });
  assert.equal(ambiguous, null);

  const wrongYear = await findTmdbApproval("Ramayana", {
    year: 2026,
    apiKey: "test",
    imdbKitEnabled: false,
    fetchImpl: async (rawUrl) => {
      const url = new URL(rawUrl);
      return {
        ok: true,
        json: async () => ({
          results: url.pathname.endsWith("/search/movie")
            ? [{ id: 1, title: "Ramayana: Rise of a Legend", release_date: "2025-11-05" }]
            : [],
        }),
      };
    },
  });
  assert.equal(wrongYear, null);
});

test("matches filename titles where TMDB uses an apostrophe", async () => {
  const match = await findTmdbApproval("Chiranjeevis Megaverse", {
    year: 2026,
    isSeries: true,
    apiKey: "test",
    fetchImpl: async (rawUrl) => {
      const url = new URL(rawUrl);
      return {
        ok: true,
        json: async () => ({
          results: url.pathname.endsWith("/search/tv")
            ? [{ id: 1, name: "Chiranjeevi's Megaverse", first_air_date: "2026-01-01" }]
            : [],
        }),
      };
    },
  });
  assert.equal(match?.hit.id, 1);
  assert.equal(match?.type, "tv");
});

test("corrects a clear title typo for movies and series while respecting year", async () => {
  const movie = await findTmdbApproval("Interstaller", {
    year: 2014,
    apiKey: "test",
    fetchImpl: async (rawUrl) => {
      const url = new URL(rawUrl);
      return {
        ok: true,
        json: async () => ({
          results: url.pathname.endsWith("/search/movie")
            ? [{ id: 8, title: "Interstellar", release_date: "2014-11-05" }]
            : [],
        }),
      };
    },
  });
  assert.equal(movie?.hit.id, 8);

  const series = await findTmdbApproval("Braking Bad", {
    year: 2008,
    isSeries: true,
    apiKey: "test",
    fetchImpl: async (rawUrl) => {
      const url = new URL(rawUrl);
      return {
        ok: true,
        json: async () => ({
          results: url.pathname.endsWith("/search/tv")
            ? [{ id: 9, name: "Breaking Bad", first_air_date: "2008-01-20" }]
            : [],
        }),
      };
    },
  });
  assert.equal(series?.hit.id, 9);

  const wrongYear = await findTmdbApproval("Interstaller", {
    year: 2014,
    apiKey: "test",
    fetchImpl: async (rawUrl) => {
      const url = new URL(rawUrl);
      const filtered = url.searchParams.has("year") || url.searchParams.has("first_air_date_year");
      return {
        ok: true,
        json: async () => ({
          results: !filtered && url.pathname.endsWith("/search/movie")
            ? [{ id: 10, title: "Interstellar", release_date: "2013-01-01" }]
            : [],
        }),
      };
    },
  });
  assert.equal(wrongYear, null);
});

test("does not auto-select ambiguous fuzzy title candidates", async () => {
  const match = await findTmdbApproval("Interstaler", {
    apiKey: "test",
    fetchImpl: async (rawUrl) => {
      const url = new URL(rawUrl);
      return {
        ok: true,
        json: async () => ({
          results: url.pathname.endsWith("/search/movie")
            ? [
                { id: 11, title: "Interstalerx", release_date: "2014-01-01" },
                { id: 12, title: "Interstalerz", release_date: "2014-01-01" },
              ]
            : [],
        }),
      };
    },
  });
  assert.equal(match, null);
});

test("uses IMDbKit title suggestions as a TMDB-only fallback", async () => {
  let imdbSearchCalls = 0;
  const match = await findTmdbApproval("Interstaller", {
    year: 2014,
    apiKey: "test",
    imdbKitEnabled: true,
    imdbSearchFn: async (query, { isSeries }) => {
      imdbSearchCalls++;
      assert.equal(query, "Interstaller");
      assert.equal(isSeries, false);
      return [{ title: "Interstellar", year: 2014, type: "movie", score: 96 }];
    },
    fetchImpl: async (rawUrl) => {
      const url = new URL(rawUrl);
      return {
        ok: true,
        json: async () => ({
          results: url.searchParams.get("query") === "Interstellar" &&
            url.pathname.endsWith("/search/movie")
            ? [{ id: 14, title: "Interstellar", release_date: "2014-11-05" }]
            : [],
        }),
      };
    },
  });
  assert.equal(match?.hit.id, 14);
  assert.equal(imdbSearchCalls, 1);
});

test("does not auto-select close IMDbKit suggestions", async () => {
  let correctionSearches = 0;
  const match = await findTmdbApproval("Interstaler", {
    apiKey: "test",
    imdbKitEnabled: true,
    imdbSearchFn: async () => [
      { title: "Interstellar", year: 2014, type: "movie", score: 91 },
      { title: "Interstaler", year: 2014, type: "movie", score: 89 },
    ],
    fetchImpl: async (rawUrl) => {
      const url = new URL(rawUrl);
      if (url.searchParams.get("query") !== "Interstaler") correctionSearches++;
      return { ok: true, json: async () => ({ results: [] }) };
    },
  });
  assert.equal(match, null);
  assert.equal(correctionSearches, 0);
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

test("retries an empty year-filtered search and still requires the exact release year", async () => {
  const requests = [];
  const match = await findTmdbApproval("ENE Repeat", {
    year: 2026,
    apiKey: "test",
    fetchImpl: async (rawUrl) => {
      const url = new URL(rawUrl);
      requests.push(url);
      const hasYearFilter = url.searchParams.has("year") || url.searchParams.has("first_air_date_year");
      const results = hasYearFilter
        ? []
        : url.pathname.endsWith("/search/movie")
          ? [{ id: 1505644, title: "ENE Repeat", release_date: "2026-11-18" }]
          : [];
      return { ok: true, json: async () => ({ results }) };
    },
  });

  assert.equal(match?.hit.id, 1505644);
  assert.equal(requests.length, 4);
  assert.equal(requests[0].searchParams.get("year"), "2026");
  assert.equal(requests[2].searchParams.has("year"), false);

  const wrongYear = await findTmdbApproval("ENE Repeat", {
    year: 2026,
    apiKey: "test",
    fetchImpl: async (rawUrl) => {
      const url = new URL(rawUrl);
      const hasYearFilter = url.searchParams.has("year") || url.searchParams.has("first_air_date_year");
      const results = hasYearFilter || !url.pathname.endsWith("/search/movie")
        ? []
        : [{ id: 1, title: "ENE Repeat", release_date: "2025-11-18" }];
      return { ok: true, json: async () => ({ results }) };
    },
  });
  assert.equal(wrongYear, null);
});
