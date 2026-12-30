import test from "node:test";
import assert from "node:assert/strict";
import { extractSearchTitle } from "./botIngest";

test("extractSearchTitle drops an uncut release tag after the year", () => {
  assert.equal(
    extractSearchTitle("Shadow.2013.UNCUT.720p.HEVC.BluRay.Hindi.2.0-Telugu.ESub.x265-HDHub4u.Ms.mkv"),
    "Shadow",
  );
});

test("extractSearchTitle preserves uncut when it is part of the movie title", () => {
  assert.equal(extractSearchTitle("Uncut Gems.2019.1080p.mkv"), "Uncut Gems");
});
