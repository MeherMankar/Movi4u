import test from "node:test";
import assert from "node:assert/strict";
import {
  createPlaybackToken,
  getPlaybackSessionTtlSeconds,
  verifyPlaybackToken,
} from "./playbackToken";

test("playback sessions last through full-length media even with a legacy short TTL setting", () => {
  const previousTtl = process.env.PLAYBACK_SESSION_TTL_SECONDS;
  try {
    delete process.env.PLAYBACK_SESSION_TTL_SECONDS;
    assert.equal(getPlaybackSessionTtlSeconds(), 21600);
    process.env.PLAYBACK_SESSION_TTL_SECONDS = "300";
    assert.equal(getPlaybackSessionTtlSeconds(), 21600);
    process.env.PLAYBACK_SESSION_TTL_SECONDS = "28800";
    assert.equal(getPlaybackSessionTtlSeconds(), 28800);
  } finally {
    if (previousTtl === undefined) delete process.env.PLAYBACK_SESSION_TTL_SECONDS;
    else process.env.PLAYBACK_SESSION_TTL_SECONDS = previousTtl;
  }
});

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
