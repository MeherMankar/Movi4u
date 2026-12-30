import test from "node:test";
import assert from "node:assert/strict";
import { selectPreferredSources } from "./sources";
import { isUnresolvedBypassSource } from "./sources";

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

test("prefers the multi-language site for the same quality", () => {
  const selected = selectPreferredSources([
    source("site1-480", "site1", "480p", "Movie.480p.Hindi-English-Tamil-Telugu.mkv"),
    source("site2-480", "site2", "480p", "Movie.480p.English.mkv"),
  ]);
  assert.deepEqual(selected.map((item) => item.id), ["site1-480"]);
});

test("combines quality coverage from multiple sites", () => {
  const selected = selectPreferredSources([
    source("site1-480", "site1", "480p", "Movie.480p.English.mkv"),
    source("site1-720", "site1", "720p", "Movie.720p.English.mkv"),
    source("site1-1080", "site1", "1080p", "Movie.1080p.English.mkv"),
    source("site2-2160", "site2", "2160p", "Movie.2160p.English.mkv"),
  ]);
  assert.deepEqual(
    selected.map((item) => item.id).sort(),
    ["site1-480", "site1-720", "site1-1080", "site2-2160"].sort(),
  );
});

test("uses only the complete site when one site has every quality", () => {
  const selected = selectPreferredSources([
    source("site1-480", "site1", "480p", "Movie.480p.English.mkv"),
    source("site1-720", "site1", "720p", "Movie.720p.English.mkv"),
    source("site1-1080", "site1", "1080p", "Movie.1080p.English.mkv"),
    source("site2-2160", "site2", "2160p", "Movie.2160p.English.mkv"),
    source("site3-480", "site3", "480p", "Movie.480p.English.mkv"),
    source("site3-720", "site3", "720p", "Movie.720p.English.mkv"),
    source("site3-1080", "site3", "1080p", "Movie.1080p.English.mkv"),
    source("site3-2160", "site3", "2160p", "Movie.2160p.English.mkv"),
  ]);
  assert.deepEqual(
    selected.map((item) => item.id).sort(),
    ["site3-480", "site3-720", "site3-1080", "site3-2160"].sort(),
  );
});

test("keeps a multi-language 480p site while using a complete site for other qualities", () => {
  const selected = selectPreferredSources([
    source("site1-480", "site1", "480p", "Movie.480p.Hindi-English-Tamil-Telugu.mkv"),
    source("site3-480", "site3", "480p", "Movie.480p.English.mkv"),
    source("site3-720", "site3", "720p", "Movie.720p.English.mkv"),
    source("site3-1080", "site3", "1080p", "Movie.1080p.English.mkv"),
    source("site3-2160", "site3", "2160p", "Movie.2160p.English.mkv"),
  ]);
  assert.deepEqual(
    selected.map((item) => item.id).sort(),
    ["site1-480", "site3-720", "site3-1080", "site3-2160"].sort(),
  );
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

test("deduplicates identical quality/site/language/file-size variants", () => {
  const selected = selectPreferredSources([
    {
      ...source("site1-1080-a", "site1", "1080p", "Movie.1080p.English.mkv"),
      fileSize: 2_600_000_000,
      container: "mkv",
    },
    {
      ...source("site1-1080-b", "site1", "1080p", "Movie.1080p.English.mkv"),
      fileSize: 2_600_000_000,
      container: "mkv",
    },
    {
      ...source("site1-720-a", "site1", "720p", "Movie.720p.English.mkv"),
      fileSize: 1_200_000_000,
      container: "mkv",
    },
  ]);
  assert.deepEqual(
    selected.map((item) => item.id).sort(),
    ["site1-1080-a", "site1-720-a"].sort(),
  );
});

test("keeps every managed browser torrent alongside preferred direct sources", () => {
  const selected = selectPreferredSources([
    source("direct-720", "site1", "720p", "Movie.720p.English.mkv"),
    { id: "torrent-720-a", provider: "torrent", quality: "720p", sourceReference: "magnet:?xt=urn:btih:one" },
    { id: "torrent-720-b", provider: "torrent", quality: "720p", sourceReference: "magnet:?xt=urn:btih:two" },
  ]);
  assert.deepEqual(
    selected.map((item) => item.id).sort(),
    ["direct-720", "torrent-720-a", "torrent-720-b"].sort(),
  );
});
