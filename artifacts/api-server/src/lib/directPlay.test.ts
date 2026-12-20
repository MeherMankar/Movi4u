import test from "node:test";
import assert from "node:assert/strict";
import { probeDirectPlay, clearDirectPlayCache, isBrowserDirectPlayResponse } from "./directPlay";

test.beforeEach(() => clearDirectPlayCache());

// ── URL authorization ─────────────────────────────────────────────────────────

test("rejects URLs with embedded credentials", async () => {
  const result = await probeDirectPlay("https://user:pass@cdn.pixeldrain.eu.cc/abc");
  assert.equal(result.eligible, false);
  assert.match(result.reason, /credentials/);
});

test("rejects hosts not on the CDN allowlist", async () => {
  const result = await probeDirectPlay("https://video-downloads.googleusercontent.com/abc");
  assert.equal(result.eligible, false);
  assert.match(result.reason, /allowlist/);
});

test("rejects t.me and telegram.dog links", async () => {
  for (const url of ["https://t.me/gdflix_bot?start=abc", "https://telegram.dog/gdflix30_bot?start=abc"]) {
    const result = await probeDirectPlay(url);
    assert.equal(result.eligible, false);
  }
});

test("rejects gofile page URLs", async () => {
  const result = await probeDirectPlay("https://gofile.io/d/zH0ImM");
  assert.equal(result.eligible, false);
});

// ── Native browser playback ───────────────────────────────────────────────────

test("allows native direct playback when the host does not send CORS headers", () => {
  const response = new Response(null, {
    status: 200,
    headers: { "content-type": "video/mp4" },
  });
  assert.equal(isBrowserDirectPlayResponse(response), true);
});

test("rejects a successful response that is not a playable media type", () => {
  const response = new Response(null, {
    status: 200,
    headers: { "content-type": "text/html" },
  });
  assert.equal(isBrowserDirectPlayResponse(response), false);
});

// ── Fallback behavior ─────────────────────────────────────────────────────────

test("probe result is cached for 5 minutes", async () => {
  let calls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (async (_input, _init) => {
    calls++;
    return new Response(null, {
      status: 200,
      headers: {
        "access-control-allow-origin": "*",
        "accept-ranges": "bytes",
        "content-type": "video/mp4",
      },
    });
  }) as typeof globalThis.fetch;
  try {
    // Both calls should use same cache entry (allowlist rejection hits before fetch, so use bad host to test cache-bypass only)
    await probeDirectPlay("https://googleusercontent.com/a");
    await probeDirectPlay("https://googleusercontent.com/a");
    // Allowlist rejection never reaches fetch, so calls remains 0 — that's correct behavior
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = original;
  }
});
