import test from "node:test";
import assert from "node:assert/strict";
import { convertSrtToVtt, validateVtt } from "./subtitles";

test("converts valid SRT to WebVTT", () => {
  const vtt = convertSrtToVtt("1\n00:00:01,000 --> 00:00:03,000\nHello\n");
  assert.match(vtt, /^WEBVTT\n/);
  assert.match(vtt, /00:00:01\.000 --> 00:00:03\.000/);
  assert.match(vtt, /Hello/);
});

test("rejects invalid SRT and malicious subtitle markup", () => {
  assert.throws(() => convertSrtToVtt("not a subtitle"));
  assert.throws(() => convertSrtToVtt("1\n00:00:01,000 --> 00:00:03,000\n<script>alert(1)</script>"));
});

test("validates WebVTT and rejects scripts", () => {
  assert.match(validateVtt("WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nHello"), /WEBVTT/);
  assert.throws(() => validateVtt("WEBVTT\n\n<script>x</script>"));
});
