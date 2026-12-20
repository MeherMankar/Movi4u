import test from "node:test";
import assert from "node:assert/strict";
import { assessTheaterPrint } from "./theaterPrintAssessment";

test("strong print keywords are decisive without OTT data", () => {
  const result = assessTheaterPrint({ filename: "Movie.CAMRip.mkv" });
  assert.equal(result.strongKeywordMatch, true);
  assert.equal(result.action, "reject");
  assert.ok(result.score >= 50);
});

test("OTT and theatrical timing adds confidence to ambiguous keywords", () => {
  const result = assessTheaterPrint({
    filename: "Movie.2026.CAM.1080p.mkv",
    theatricalDate: "2026-01-10",
    ottReleaseDate: "2026-03-01",
    now: new Date("2026-01-20T00:00:00Z"),
  });
  assert.equal(result.ambiguousKeywordMatch, true);
  assert.equal(result.ottTheatricalGapDays, 50);
  assert.equal(result.action, "reject");
  assert.equal(result.flaggedCount, 3);
});

test("release dates alone do not create a print assessment", () => {
  const result = assessTheaterPrint({
    theatricalDate: "2026-01-10",
    ottReleaseDate: "2025-03-01",
    now: new Date("2026-12-20T00:00:00Z"),
  });
  assert.equal(result.action, "allow");
  assert.equal(result.strongKeywordMatch, false);
  assert.equal(result.ambiguousKeywordMatch, false);
});
