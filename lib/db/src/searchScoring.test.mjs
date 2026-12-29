import test from "node:test";
import assert from "node:assert/strict";
import { titleSearchScore } from "./searchScoring.mjs";

test("a short title contained inside a longer query is not treated as a match", () => {
  assert.ok(titleSearchScore("lord of the rings", { title: "R" }) < 0.58);
});

test("a title containing the search phrase remains a strong match", () => {
  assert.ok(titleSearchScore("lord of the rings", { title: "The Lord of the Rings" }) >= 0.92);
});

test("one extra trailing character is treated as a clear typo", () => {
  assert.ok(titleSearchScore("ramayana", { title: "Ramayan" }) >= 0.58);
});
