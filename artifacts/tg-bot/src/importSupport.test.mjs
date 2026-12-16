import test from "node:test";
import assert from "node:assert/strict";
import { parsePrivateMessageLink, videoExtensionFor } from "./importSupport.mjs";

test("parses private Telegram channel post links", () => {
  assert.deepEqual(parsePrivateMessageLink("https://t.me/c/1234567890/42?single"), {
    channelId: 1234567890,
    messageId: 42,
  });
});

test("rejects links that do not identify a private channel post", () => {
  for (const link of [
    "https://t.me/public_channel/42",
    "https://example.com/c/123/42",
    "https://t.me/c/123/4/extra",
  ]) {
    assert.throws(() => parsePrivateMessageLink(link));
  }
});

test("accepts known video extensions and rejects unknown file types", () => {
  assert.equal(videoExtensionFor({
    mimeType: "application/octet-stream",
    attributes: [
      { className: "DocumentAttributeVideo" },
      { className: "DocumentAttributeFilename", fileName: "movie.mkv" },
    ],
  }), "mkv");
  assert.equal(videoExtensionFor({
    mimeType: "application/octet-stream",
    attributes: [{ className: "DocumentAttributeFilename", fileName: "archive.zip" }],
  }), null);
  assert.equal(videoExtensionFor({
    mimeType: "application/octet-stream",
    attributes: [{ className: "DocumentAttributeFilename", fileName: "movie.mp4" }],
  }), null);
});

test("recognizes common video containers and transport streams", () => {
  for (const extension of [
    "3g2", "3gp", "asf", "avi", "f4v", "flv", "m2ts", "m4v", "mkv",
    "mov", "mp4", "mpeg", "mpg", "mts", "ogv", "ts", "vob", "webm", "wmv",
  ]) {
    assert.equal(videoExtensionFor({
      mimeType: "application/octet-stream",
      attributes: [
        { className: "DocumentAttributeVideo" },
        { className: "DocumentAttributeFilename", fileName: `video.${extension}` },
      ],
    }), extension);
  }
});
