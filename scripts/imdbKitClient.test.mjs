import test from "node:test";
import assert from "node:assert/strict";
import {
  isImdbKitEnabled,
  searchImdbKitCandidates,
} from "../lib/imdb-kit-client/src/index.mjs";

test("keeps IMDbKit searches disabled when explicitly opted out", async () => {
  assert.equal(isImdbKitEnabled("false"), false);
  const candidates = await searchImdbKitCandidates("Interstaller", { enabled: false });
  assert.deepEqual(candidates, []);
});

test("enables IMDbKit when its environment setting is absent or not false", () => {
  assert.equal(isImdbKitEnabled(undefined), true);
  assert.equal(isImdbKitEnabled(""), true);
  assert.equal(isImdbKitEnabled("true"), true);
});
