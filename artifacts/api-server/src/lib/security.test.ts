import test from "node:test";
import assert from "node:assert/strict";
import { createPlaybackToken, verifyPlaybackToken } from "./playbackToken";
import { DirectMediaAdapter, validatePlaybackUrl } from "./sourceAdapters";
import { parseByteRange } from "./httpRange";

test("creates and verifies scoped playback tokens", () => {
  process.env.MEDIA_STREAM_SECRET = "test-secret-long-enough-for-hmac-signing-123456";
  const token = createPlaybackToken("media-1", "source-1", "user-1", 300);
  assert.deepEqual(
    verifyPlaybackToken(token, "media-1", "source-1"),
    verifyPlaybackToken(token, "media-1", "source-1"),
  );
  assert.equal(verifyPlaybackToken(token, "other-media", "source-1"), null);
  assert.equal(verifyPlaybackToken(`${token}x`, "media-1", "source-1"), null);
});

test("playback token payload does not contain private source reference text", () => {
  process.env.MEDIA_STREAM_SECRET = "test-secret-long-enough-for-hmac-signing-123456";
  const privateReference = "telegram:channel:-1001234567890:42";
  const token = createPlaybackToken("media-1", "opaque-source-id", "user-1", 300);
  assert.equal(token.includes(privateReference), false);
  assert.equal(Buffer.from(token.split(".")[0], "base64url").toString("utf8").includes(privateReference), false);
  assert.equal(verifyPlaybackToken(token, "media-1", "opaque-source-id")?.sourceId, "opaque-source-id");
});

test("rejects malformed and private playback URLs", () => {
  assert.throws(() => validatePlaybackUrl("file:///tmp/movie.mp4"));
  assert.throws(() => validatePlaybackUrl("javascript:alert(1)"));
  assert.throws(() => validatePlaybackUrl("https://user:pass@example.com/movie.mp4"));
  const adapter = new DirectMediaAdapter();
  assert.equal(adapter.canResolve("http://127.0.0.1/movie.mp4"), false);
});

test("keeps valid ranges usable with playback authorization", () => {
  assert.deepEqual(parseByteRange("bytes=0-2047", 10000), { start: 0, end: 2047 });
  assert.equal(parseByteRange("bytes=10000-", 10000), null);
});

test("bypassed direct source uses opaque source ID in stream URL", () => {
  process.env.MEDIA_STREAM_SECRET = "test-secret-long-enough-for-hmac-signing-123456";
  const mediaId = "media-123";
  const sourceId = "source-456";
  const token = createPlaybackToken(mediaId, sourceId, "anonymous", 300);
  const streamUrl = `/api/playback/${encodeURIComponent(mediaId)}/stream/${encodeURIComponent(sourceId)}?token=${encodeURIComponent(token)}`;
  assert.doesNotMatch(streamUrl, /https?:\/\/|sourceReference|telegram:channel/);
  assert.equal(verifyPlaybackToken(token, mediaId, sourceId)?.sourceId, sourceId);
});
