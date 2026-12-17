import test from "node:test";
import assert from "node:assert/strict";
import { parseFileName, semanticKey } from "./fileParser.mjs";

test("extracts movie title, quality, language and year", () => {
  const parsed = parseFileName("Doctor.Strange.2022.1080p.Hindi.WEB-DL.mkv");
  assert.equal(parsed.title, "Doctor Strange");
  assert.equal(parsed.year, 2022);
  assert.equal(parsed.quality, "1080p");
  assert.equal(parsed.language, "hindi");
  assert.equal(parsed.category, "movie");
});

test("extracts series season and episode", () => {
  const parsed = parseFileName("Dark.S02E05.720p.Hindi.mkv");
  assert.equal(parsed.title, "Dark");
  assert.equal(parsed.season, 2);
  assert.equal(parsed.episode, 5);
  assert.equal(parsed.category, "series");
  assert.ok(semanticKey(parsed).includes(":s"));
});
