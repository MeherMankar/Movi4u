import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveSourceFileSize,
  sourceBelongsToMedia,
  sourceReferenceForResolvedLink,
} from "./mediaSourceRefresh";

test("does not reuse a globally matching source owned by another media item", () => {
  assert.equal(sourceBelongsToMedia({ mediaId: "media-1" }, "media-1"), true);
  assert.equal(sourceBelongsToMedia({ mediaId: "media-2" }, "media-1"), false);
  assert.equal(sourceBelongsToMedia({}, "media-1"), false);
});

test("keeps the submitted DDL provider page as the saved source reference", () => {
  const providerUrl = "https://hubcloud.example/box/123";
  assert.equal(sourceReferenceForResolvedLink(providerUrl, {
    url: "https://cdn.example/video.mp4",
    resolverPageUrl: "https://drivefire.example/file/456",
  }), providerUrl);
});

test("uses the deepest DDL provider page when the submitted origin is a catalog page", () => {
  assert.equal(sourceReferenceForResolvedLink("https://index.example/title", {
    url: "https://cdn.example/video.mp4",
    resolverPageUrl: "https://drivefire.example/file/456",
  }), "https://drivefire.example/file/456");
});

test("uses validated content length when no size was reported by the index or bypass result", () => {
  assert.equal(resolveSourceFileSize(undefined, null, 2_500_000), 2_500_000);
  assert.equal(resolveSourceFileSize("3.5 GB", null, 2_500_000), Math.round(3.5 * 1024 ** 3));
  assert.equal(resolveSourceFileSize(undefined, undefined, -1), null);
});
