import test from "node:test";
import assert from "node:assert/strict";
import {
  findBestTmdbMatch,
  rankTmdbTokenMatches,
  scoreTmdbTitle,
  selectTmdbMatch,
  tmdbSearchTerms,
} from "./tmdbMatch";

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

test("fuzzy-matches movie and TV typos only when one year-compatible result is clear", async () => {
  const movie = await findBestTmdbMatch(
    [{ query: "Interstaller", year: 2014, preferredType: "movie" }],
    async (_query, type) => type === "movie"
      ? [{ id: 8, title: "Interstellar", release_date: "2014-11-05" }]
      : [],
  );
  assert.equal(movie?.hit.id, 8);

  const series = await findBestTmdbMatch(
    [{ query: "Braking Bad", year: 2008, preferredType: "tv" }],
    async (_query, type) => type === "tv"
      ? [{ id: 9, name: "Breaking Bad", first_air_date: "2008-01-20" }]
      : [],
  );
  assert.equal(series?.hit.id, 9);

  const wrongYear = await findBestTmdbMatch(
    [{ query: "Interstaller", year: 2014, preferredType: "movie" }],
    async (_query, type) => type === "movie"
      ? [{ id: 10, title: "Interstellar", release_date: "2013-01-01" }]
      : [],
  );
  assert.equal(wrongYear, null);
});

test("uses IMDbKit title suggestions as a TMDB-only fallback", async () => {
  const searchQueries: string[] = [];
  let imdbSearchCalls = 0;
  const match = await findBestTmdbMatch(
    [{ query: "Interstaller", year: 2014, preferredType: "movie" }],
    async (query, type) => {
      searchQueries.push(`${type}:${query}`);
      return query === "Interstellar" && type === "movie"
        ? [{ id: 14, title: "Interstellar", release_date: "2014-11-05" }]
        : [];
    },
    async (query, isSeries) => {
      imdbSearchCalls++;
      assert.equal(query, "Interstaller");
      assert.equal(isSeries, false);
      return [{ title: "Interstellar", year: 2014, type: "movie", score: 96 }];
    },
  );
  assert.equal(match?.hit.id, 14);
  assert.equal(imdbSearchCalls, 1);
  assert.ok(searchQueries.includes("movie:Interstellar"));
});

test("corrects multi-character misspellings through IMDbKit suggestions", async () => {
  for (const query of ["pirates of the carabien", "pirates of the carabian"]) {
    const match = await findBestTmdbMatch(
      [{ query, preferredType: "movie" }],
      async (searchQuery, type) => searchQuery === "Pirates of the Caribbean" && type === "movie"
        ? [{ id: 15, title: "Pirates of the Caribbean", release_date: "2003-07-09" }]
        : [],
      async (searchQuery, isSeries) => {
        assert.equal(searchQuery, query);
        assert.equal(isSeries, false);
        return [{ title: "Pirates of the Caribbean", year: 2003, type: "movie", score: 97 }];
      },
    );
    assert.equal(match?.hit.id, 15);
  }
});

test("ranks TMDB token results for misspellings without IMDbKit", () => {
  const candidates = [
    { id: 21, title: "Pirates of the Caribbean: The Curse of the Black Pearl" },
    { id: 22, title: "Pirates of the Caribbean: Dead Man's Chest" },
    { id: 23, title: "The Pirate Movie" },
  ];

  for (const query of ["pirates of the carabien", "pirates of the carabian"]) {
    const matches = rankTmdbTokenMatches(candidates, query);
    assert.deepEqual(matches.map((match) => match.id), [21, 22]);
    assert.deepEqual(tmdbSearchTerms(query), [query.split(" ").at(-1), "pirates"]);
  }
});

test("does not accept an ambiguous fuzzy title or short typo", () => {
  const ambiguous = selectTmdbMatch([
    { id: 11, title: "Interstalerx", release_date: "2014-01-01" },
    { id: 12, title: "Interstalerz", release_date: "2014-01-01" },
  ], "Interstaler", "movie");
  assert.equal(ambiguous, null);
  assert.equal(scoreTmdbTitle("Upp", { id: 13, title: "Up" }), 0);
});

test("does not use IMDbKit when its top title suggestions are ambiguous", async () => {
  const searchQueries: string[] = [];
  const match = await findBestTmdbMatch(
    [{ query: "Interstaler", preferredType: "movie" }],
    async (query, type) => {
      searchQueries.push(`${type}:${query}`);
      return [];
    },
    async () => [
      { title: "Interstellar", year: 2014, type: "movie", score: 91 },
      { title: "Interstaler", year: 2014, type: "movie", score: 89 },
    ],
  );
  assert.equal(match, null);
  assert.ok(!searchQueries.some((query) => query.includes(":Interstellar")));
});

test("tries alternate title candidates when bypass metadata contains a generic filename", async () => {
  const queries: string[] = [];
  const match = await findBestTmdbMatch(
    [
      { query: "HDHub4u", preferredType: "movie" },
      { query: "Nakhrewaalii", preferredType: "movie", year: 2024 },
    ],
    async (query, type) => {
      queries.push(`${type}:${query}`);
      return query === "Nakhrewaalii" && type === "movie"
        ? [{ id: 3, title: "Nakhrewaalii", release_date: "2024-01-01" } as const]
        : [];
    },
  );
  assert.equal(match?.hit.id, 3);
  assert.ok(queries.includes("movie:Nakhrewaalii"));
});
