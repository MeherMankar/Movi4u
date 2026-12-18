import test from "node:test";
import assert from "node:assert/strict";
import { parseReportedFileSize } from "./sourceMetadata.mjs";

test("parses reported byte and unit-based file sizes", () => {
  assert.equal(parseReportedFileSize("1610612736"), 1610612736);
  assert.equal(parseReportedFileSize("1.5 GB"), Math.round(1.5 * 1024 ** 3));
  assert.equal(parseReportedFileSize("700 MiB"), 700 * 1024 ** 2);
});

test("ignores unavailable or unsafe file-size descriptions", () => {
  assert.equal(parseReportedFileSize(undefined), null);
  assert.equal(parseReportedFileSize("unknown"), null);
  assert.equal(parseReportedFileSize("Infinity GB"), null);
  assert.equal(parseReportedFileSize("999999999999999999 TB"), null);
});
