import test from "node:test";
import assert from "node:assert/strict";
import { createPlaybackToken, verifyPlaybackToken } from "./playbackToken";

test("download tokens cannot authorize playback streams", () => {
  const previousSecret = process.env.MEDIA_STREAM_SECRET;
  process.env.MEDIA_STREAM_SECRET = "test-media-stream-secret-that-is-long-enough";

  try {
    const downloadToken = createPlaybackToken("media-1", "source-1", "anonymous", 60, "download");
    const playbackToken = createPlaybackToken("media-1", "source-1", "anonymous");

    assert.equal(verifyPlaybackToken(downloadToken, "media-1", "source-1", "download")?.purpose, "download");
    assert.equal(verifyPlaybackToken(downloadToken, "media-1", "source-1", "playback"), null);
    assert.equal(verifyPlaybackToken(playbackToken, "media-1", "source-1", "playback")?.purpose, "playback");
    assert.equal(verifyPlaybackToken(playbackToken, "media-1", "source-1", "download"), null);
  } finally {
    if (previousSecret === undefined) delete process.env.MEDIA_STREAM_SECRET;
    else process.env.MEDIA_STREAM_SECRET = previousSecret;
  }
});
