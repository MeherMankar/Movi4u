import assert from "node:assert/strict";
import test from "node:test";
import { isValidWebTorrentMagnet } from "./webTorrentMagnet.js";

test("accepts BitTorrent v1 magnet links with hex or base32 info hashes", () => {
  assert.equal(isValidWebTorrentMagnet(`magnet:?xt=urn:btih:${"a".repeat(40)}`), true);
  assert.equal(isValidWebTorrentMagnet(`magnet:?xt=urn:btih:${"a".repeat(32)}`), true);
});

test("rejects links without a valid BitTorrent info hash", () => {
  assert.equal(isValidWebTorrentMagnet("https://example.test/video.mp4"), false);
  assert.equal(isValidWebTorrentMagnet("magnet:?xt=urn:btih:not-a-hash"), false);
  assert.equal(isValidWebTorrentMagnet("magnet:?dn=title"), false);
});
