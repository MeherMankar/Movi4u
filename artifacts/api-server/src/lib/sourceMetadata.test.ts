import test from "node:test";
import assert from "node:assert/strict";
import { extractVideoContainer, extractVideoQuality, parseReportedFileSize } from "./sourceMetadata";

test("parses reported byte and unit-based file sizes", () => {
  assert.equal(parseReportedFileSize("1610612736"), 1610612736);
  assert.equal(parseReportedFileSize("1.5 GB"), Math.round(1.5 * 1024 ** 3));
  assert.equal(parseReportedFileSize("700 MiB"), 700 * 1024 ** 2);
  assert.equal(parseReportedFileSize("**3.89GB**"), Math.round(3.89 * 1024 ** 3));
});

test("extracts resolution and container metadata from bypass filenames", () => {
  const filename = "Por.Thozil.2023.1440p.SONY.WEB-DL.Tamil.DDP.5.1.Atmos.448K.HEVC.H265-JeRi.mkv";
  assert.equal(extractVideoQuality(filename), "1440p");
  assert.equal(extractVideoContainer(filename), "mkv");
});

test("ignores unavailable or unsafe file-size descriptions", () => {
  assert.equal(parseReportedFileSize(undefined), null);
  assert.equal(parseReportedFileSize("unknown"), null);
  assert.equal(parseReportedFileSize("Infinity GB"), null);
  assert.equal(parseReportedFileSize("999999999999999999 TB"), null);
});
