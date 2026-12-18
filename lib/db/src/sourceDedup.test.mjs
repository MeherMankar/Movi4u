import test from "node:test";
import assert from "node:assert/strict";
import { matchesEquivalentSource } from "./sourceDedup.mjs";

const existing = {
  mediaId: "media-1",
  provider: "direct",
  quality: "1080p HEVC",
  language: "Hindi-English",
  fileSize: 1_820_000_000,
  originalFilename: "Meher1.2026.1080p.WEB-DL.mkv",
};

test("matches the same media, quality, and size despite filename and host changes", () => {
  assert.equal(matchesEquivalentSource(existing, {
    ...existing,
    quality: "1080P",
    language: "English Hindi",
    originalFilename: "Meher2.1080p.HEVC.WEB-DL.mkv",
    sourceReference: "https://different-host.example/meher2",
  }), true);
});

test("keeps sources distinct when the media, quality, size, or language differs", () => {
  assert.equal(matchesEquivalentSource(existing, { ...existing, mediaId: "media-2" }), false);
  assert.equal(matchesEquivalentSource(existing, { ...existing, quality: "720p" }), false);
  assert.equal(matchesEquivalentSource(existing, { ...existing, fileSize: 1_820_000_001 }), false);
  assert.equal(matchesEquivalentSource(existing, { ...existing, language: "Hindi" }), false);
  assert.equal(matchesEquivalentSource(existing, { ...existing, language: null }), false);
  assert.equal(matchesEquivalentSource(existing, {
    ...existing,
    quality: "1080p",
    originalFilename: "Meher.2026.1080p.WEB-DL.mkv",
  }), false);
  assert.equal(matchesEquivalentSource(existing, {
    ...existing,
    container: "mp4",
    originalFilename: "Meher.2026.1080p.HEVC.WEB-DL.mp4",
  }), false);
  assert.equal(matchesEquivalentSource({
    ...existing,
    quality: "1080p",
    originalFilename: "Meher.1080p.x265.WEB-DL.mkv",
  }, {
    ...existing,
    quality: "1080p",
    originalFilename: "Meher.1080p.x264.WEB-DL.mkv",
  }), false);
});

test("does not use incomplete metadata for heuristic matching", () => {
  assert.equal(matchesEquivalentSource(existing, { ...existing, fileSize: null }), false);
  assert.equal(matchesEquivalentSource(existing, {
    ...existing,
    quality: null,
    resolution: null,
    originalFilename: "Meher.2026.WEB-DL.mkv",
  }), false);
});

test("matches a TV episode only when season and episode agree", () => {
  const firstEpisode = {
    ...existing,
    mediaId: "series-1",
    provider: "direct",
    originalFilename: "Meher.S01E02.1080p.WEB-DL.mkv",
    isSeries: true,
  };
  assert.equal(matchesEquivalentSource(firstEpisode, {
    ...firstEpisode,
    originalFilename: "Meher.S1E2.1080p.WEB-DL.mkv",
  }), true);
  assert.equal(matchesEquivalentSource(firstEpisode, {
    ...firstEpisode,
    originalFilename: "Meher.S01E03.1080p.WEB-DL.mkv",
  }), false);
  assert.equal(matchesEquivalentSource(firstEpisode, {
    ...firstEpisode,
    originalFilename: "Meher.1080p.WEB-DL.mkv",
  }), false);
});

test("does not merge different parts of a release", () => {
  assert.equal(matchesEquivalentSource({
    ...existing,
    originalFilename: "Meher.1080p.Part1.mkv",
  }, {
    ...existing,
    originalFilename: "Meher.1080p.Part2.mkv",
  }), false);
});
