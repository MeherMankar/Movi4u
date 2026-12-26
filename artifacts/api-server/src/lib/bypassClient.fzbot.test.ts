import test from "node:test";
import assert from "node:assert/strict";

process.env.FZBYPASS_API_URL = "https://fzbot.example/api";
process.env.FZBYPASS_API_KEY = "fz-test-key";
const { bypassUrl } = await import("./bypassClient");

test("routes Movies4u through FZBypassBot and preserves anchor metadata", async () => {
  const originalFetch = globalThis.fetch;
  let requestUrl = "";
  globalThis.fetch = (async (input) => {
    requestUrl = String(input);
    return new Response(JSON.stringify({
      ok: true,
      result: '<b>Movie.1080p.AMZN.WEB-DL</b><a href="https://mirror.example/movie">Download 1080p</a>',
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;

  try {
    const result = await bypassUrl("https://movies4u.example/movie");
    assert.equal(result.success, true);
    if (!result.success) return;
    assert.equal(requestUrl, "https://fzbot.example/api/bypass");
    assert.equal(result.links[0].url, "https://mirror.example/movie");
    assert.equal(result.links[0].name, "Movie.1080p.AMZN.WEB-DL");
    assert.equal(result.links[0].quality, "1080p");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
