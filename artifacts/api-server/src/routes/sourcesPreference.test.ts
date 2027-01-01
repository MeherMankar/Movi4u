import test from "node:test";
import assert from "node:assert/strict";
import {
  compareSourcePreference,
  includeAllSources,
  isDuduxSource,
  isUnresolvedBypassSource,
} from "./sources";

function source(id: string, site: string, quality: string, filename: string) {
  return {
    id,
    label: `WEB-DL - ${site}`,
    quality,
    resolution: quality,
    originalFilename: filename,
    sourceReference: `https://cdn.example/${id}.mp4`,
    originUrl: `https://${site}.example/movie`,
    streamable: true,
  };
}

test("keeps every quality and site source, including duplicate variants", () => {
  const selected = includeAllSources([
    source("site1-480", "site1", "480p", "Movie.480p.Hindi-English-Tamil-Telugu.mkv"),
    source("site2-480", "site2", "480p", "Movie.480p.English.mkv"),
    source("site1-480-alt", "site1", "480p", "Movie.480p.Hindi-English-Tamil-Telugu.mkv"),
    source("site1-720", "site1", "720p", "Movie.720p.English.mkv"),
  ]);
  assert.deepEqual(selected.map((item) => item.id), [
    "site1-480",
    "site2-480",
    "site1-480-alt",
    "site1-720",
  ]);
});

test("prioritizes DuduX and its highest-quality source without dropping other sites", () => {
  const sources = includeAllSources([
    source("other-2160", "other", "2160p", "Movie.2160p.English.mkv"),
    source("dudux-720", "dudux", "720p", "Movie.720p.English.mkv"),
    source("dudux-1080", "dudux", "1080p", "Movie.1080p.English.mkv"),
  ]).sort(compareSourcePreference);
  assert.deepEqual(sources.map((item) => item.id), [
    "dudux-1080",
    "dudux-720",
    "other-2160",
  ]);
  assert.equal(isDuduxSource({ originUrl: "https://ddl.dudux.lol/title" }), true);
});

test("treats a bypass page URL as unresolved even when isResolvedDdl is stale", () => {
  assert.equal(isUnresolvedBypassSource({
    provider: "direct",
    sourceReference: "https://hblinks.lol/archives/121048",
    isResolvedDdl: true,
  }), true);
  assert.equal(isUnresolvedBypassSource({
    provider: "direct",
    sourceReference: "https://cdn.example/movie.mp4",
    isResolvedDdl: true,
  }), false);
  assert.equal(isUnresolvedBypassSource({
    provider: "direct",
    sourceReference: "https://appdrive.example/file/123",
    originUrl: "https://index.example/title",
    isResolvedDdl: true,
  }), false);
});

test("keeps all source providers", () => {
  const selected = includeAllSources([
    source("direct-720", "site1", "720p", "Movie.720p.English.mkv"),
    { id: "torrent-720-a", provider: "torrent", quality: "720p", sourceReference: "magnet:?xt=urn:btih:one" },
    { id: "torrent-720-b", provider: "torrent", quality: "720p", sourceReference: "magnet:?xt=urn:btih:two" },
  ]);
  assert.deepEqual(
    selected.map((item) => item.id).sort(),
    ["direct-720", "torrent-720-a", "torrent-720-b"].sort(),
  );
});
