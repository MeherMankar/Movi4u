import test from "node:test";
import assert from "node:assert/strict";
import {
  extractVideoContainer,
  extractVideoQuality,
  extractReportedFileSize,
  extractReleaseSource,
  extractLanguages,
  isCamOrTheaterPrint,
  parseReportedFileSize,
  rankVideoQualityLinks,
  sameVideoQuality,
} from "./sourceMetadata";

test("parses reported byte and unit-based file sizes", () => {
  assert.equal(parseReportedFileSize("1610612736"), 1610612736);
  assert.equal(parseReportedFileSize("1.5 GB"), Math.round(1.5 * 1024 ** 3));
  assert.equal(parseReportedFileSize("700 MiB"), 700 * 1024 ** 2);
  assert.equal(parseReportedFileSize("**3.89GB**"), Math.round(3.89 * 1024 ** 3));
});

test("extracts file sizes embedded in link labels or filenames", () => {
  assert.equal(extractReportedFileSize("1080p WEB-DL - 3.89 GB"), Math.round(3.89 * 1024 ** 3));
  assert.equal(extractReportedFileSize("Movie.720p.700MiB.mkv"), 700 * 1024 ** 2);
  assert.equal(extractReportedFileSize("1080p WEB-DL"), null);
});

test("extracts resolution and container metadata from bypass filenames", () => {
  const filename = "Por.Thozil.2023.1440p.SONY.WEB-DL.Tamil.DDP.5.1.Atmos.448K.HEVC.H265-JeRi.mkv";
  assert.equal(extractVideoQuality(filename), "1440p");
  assert.equal(extractVideoQuality("Movie.2026.2K.WEB-DL.mkv"), "1440p");
  assert.equal(extractVideoContainer(filename), "mkv");
});

test("extracts release source and streaming origin", () => {
  assert.equal(
    extractReleaseSource("Movie.1080p.AMZN.WEB-DL.Hindi.mkv"),
    "WEB-DL - Amazon",
  );
  assert.equal(extractReleaseSource("Movie.720p.BluRay.x265.mkv"), "BluRay");
  assert.equal(extractReleaseSource("Movie.1080p.HDRip.mkv"), "HDRip");
  assert.equal(extractReleaseSource("Movie.1080p.H264.mkv"), null);
});

test("extracts every individual language from a multi-language filename", () => {
  assert.deepEqual(
    extractLanguages("Movie.480p.Hindi-English-Tamil-Telugu.MKV"),
    ["Hindi", "English", "Tamil", "Telugu"],
  );
});

test("playback fallback matching never crosses video resolutions", () => {
  assert.equal(
    sameVideoQuality({ resolution: "1080p", originalFilename: "Movie.1080p.mkv" }, { quality: "1080p" }),
    true,
  );
  assert.equal(
    sameVideoQuality({ resolution: "1080p" }, { resolution: "480p" }),
    false,
  );
  assert.equal(sameVideoQuality({}, {}), true);
  assert.equal(sameVideoQuality({}, { quality: "720p" }), false);
});

test("refresh candidates keep the indexed resolution and prefer matching bypass links", () => {
  const links = [
    { url: "https://files.example/720p.mkv", name: "720p" },
    { url: "https://files.example/unknown.mkv", name: "Download" },
    { url: "https://files.example/1080p.mkv", name: "1080p" },
  ];
  assert.deepEqual(
    rankVideoQualityLinks("1080p", links).map((link) => link.url),
    ["https://files.example/1080p.mkv", "https://files.example/unknown.mkv"],
  );
});

test("ignores unavailable or unsafe file-size descriptions", () => {
  assert.equal(parseReportedFileSize(undefined), null);
  assert.equal(parseReportedFileSize("unknown"), null);
  assert.equal(parseReportedFileSize("Infinity GB"), null);
  assert.equal(parseReportedFileSize("999999999999999999 TB"), null);
});

test("detects common cam and theatrical-print release tags", () => {
  for (const filename of [
    "Movie.2026.CAMRip.mkv",
    "Movie.2026.HD-CAM.1080p.mp4",
    "Movie.2026.HDTS.x264.mkv",
    "Movie.2026.HDTC.x264.mkv",
    "Movie.2026.HQ-CAM.avi",
    "Movie.2026.CAM-HQ.mkv",
    "Movie.2026.TS.x264.mkv",
    "Movie.2026.Telesync.avi",
    "Movie.2026.TeleCine.mkv",
    "Movie.2026.DVDScreener.mkv",
    "Movie.2026.BDSCR.mkv",
    "Movie.2026.WEB-SCR.mkv",
    "Movie.2026.Workprint.mkv",
    "Movie.2026.Pre-DVD.mkv",
    "Movie.2026.DCP",
    "Movie.2026.Theater.Print.mkv",
    "Movie.2026.Theatrical.Release",
    "Movie.2026.Cinema.Print.mkv",
    "Movie.2026.Line.Audio.mkv",
  ]) {
    assert.equal(isCamOrTheaterPrint(filename), true, filename);
  }
});

test("does not mistake ordinary titles or a transport-stream extension for release tags", () => {
  assert.equal(isCamOrTheaterPrint("The.Cameraman.2026.1080p.WEB-DL.mkv"), false);
  assert.equal(isCamOrTheaterPrint("Scream.2026.1080p.WEB-DL.ts"), false);
  assert.equal(isCamOrTheaterPrint("Theatre.Kid.2026.720p.WEBRip.mkv"), false);
  assert.equal(isCamOrTheaterPrint("The.TS.Project.2026.1080p.WEB-DL.mkv"), false);
  assert.equal(isCamOrTheaterPrint("The.TC.Story.2026.1080p.BluRay.mkv"), false);
  assert.equal(isCamOrTheaterPrint("Cam.2018.1080p.WEB-DL.mkv"), false);
  assert.equal(isCamOrTheaterPrint("Movie.2026.1080p.WEB-DL.x265.mkv"), false);
  assert.equal(isCamOrTheaterPrint("Show.S01E02.720p.WEBRip.x264.mkv"), false);
  assert.equal(isCamOrTheaterPrint("Movie.2026.1080p.BluRay.x265.mkv"), false);
  assert.equal(isCamOrTheaterPrint("Movie.2026.1080p.BRRip.x264.mkv"), false);
  assert.equal(isCamOrTheaterPrint("Movie.2026.1080p.HDRip.x264.mkv"), false);
});
