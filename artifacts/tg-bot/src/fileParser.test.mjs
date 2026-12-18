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

test("strips a Telegram handle prefix and keeps the movie year", () => {
  const parsed = parseFileName("# @PrakyTV - Malena (2000).mkv");
  assert.equal(parsed.title, "Malena");
  assert.equal(parsed.releaseYear, 2000);
});

test("strips a known channel title prefix without changing the original filename", () => {
  const fileName = "Praky TV | Malena.2000.1080p.mkv";
  const parsed = parseFileName(fileName, { channelNames: ["Praky TV"] });
  assert.equal(parsed.title, "Malena");
  assert.equal(parsed.originalFilename, fileName);
});

test("does not strip channel-like words from inside a movie title", () => {
  const parsed = parseFileName("The PrakyTV Story.2024.1080p.mkv", {
    channelNames: ["PrakyTV"],
  });
  assert.equal(parsed.title, "The PrakyTV Story");
});
