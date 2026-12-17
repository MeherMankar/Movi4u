import test from "node:test";
import assert from "node:assert/strict";
import { buildMediaPartGroups } from "./mediaGrouping.mjs";

test("groups deterministic movie parts and preserves duplicate/missing parts", () => {
  const groups = buildMediaPartGroups([
    { id: "1", cleanTitle: "Example Movie", releaseYear: 2024, part: 1 },
    { id: "2", cleanTitle: "Example Movie", releaseYear: 2024, part: 2 },
    { id: "3", cleanTitle: "Example Movie", releaseYear: 2024, part: 2 },
  ]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].partNumbers, [1, 2]);
  assert.deepEqual(groups[0].duplicatePartNumbers, [2]);
  assert.deepEqual(groups[0].missingPartNumbers, []);
});

test("does not group unrelated titles", () => {
  const groups = buildMediaPartGroups([
    { id: "1", cleanTitle: "Alpha", part: 1 },
    { id: "2", cleanTitle: "Beta", part: 2 },
  ]);
  assert.deepEqual(groups, []);
});

test("reports missing parts without inventing records", () => {
  const groups = buildMediaPartGroups([
    { id: "1", cleanTitle: "Example", part: 1 },
    { id: "3", cleanTitle: "Example", part: 3 },
  ]);
  assert.deepEqual(groups[0].missingPartNumbers, [2]);
});
