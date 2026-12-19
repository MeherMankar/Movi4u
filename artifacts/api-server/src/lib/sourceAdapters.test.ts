import test from "node:test";
import assert from "node:assert/strict";
import { DirectMediaAdapter, requiresProviderPageResolution, TelegramMediaAdapter } from "./sourceAdapters";

test("direct adapter accepts only recognized HTTP(S) URLs", () => {
  const adapter = new DirectMediaAdapter();
  assert.equal(adapter.canResolve("https://example.com/movie.mp4"), true);
  assert.equal(adapter.canResolve("file:///tmp/movie.mp4"), false);
  assert.equal(adapter.canResolve("javascript:alert(1)"), false);
});

test("direct adapter rejects embedded URL credentials", () => {
  const adapter = new DirectMediaAdapter();
  assert.equal(adapter.canResolve("https://user:pass@example.com/movie.mp4"), false);
});

test("telegram adapter requires an explicit Telegram reference", () => {
  const adapter = new TelegramMediaAdapter();
  assert.equal(adapter.canResolve("telegram:channel:-100123:42"), true);
  assert.equal(adapter.canResolve("https://t.me/c/123/42"), false);
});

test("known file-host landing pages require bypass resolution", () => {
  assert.equal(requiresProviderPageResolution("https://buzzheavier.com/abc"), true);
  assert.equal(requiresProviderPageResolution("https://www.vikingfile.com/file/abc"), true);
  assert.equal(requiresProviderPageResolution("https://nexdrive.fit/abc"), true);
  assert.equal(requiresProviderPageResolution("https://example.com/movie.mkv"), false);
  assert.equal(requiresProviderPageResolution("https://buzzheavier.com.example.org/file"), false);
});

test("direct adapter validates with a bounded Range GET", async () => {
  const originalFetch = globalThis.fetch;
  let requestMethod = "";
  let requestRange = "";
  globalThis.fetch = (async (_input, init) => {
    requestMethod = String(init?.method || "");
    requestRange = String(new Headers(init?.headers).get("Range") || "");
    return new Response("", {
      status: 206,
      headers: {
        "content-type": "video/mp4",
        "content-length": "1",
        "accept-ranges": "bytes",
      },
    });

  }) as typeof fetch;

  try {
    const result = await new DirectMediaAdapter().validate({
      provider: "direct",
      playbackType: "direct",
      resolvedUrl: "https://example.com/video.mp4",
      supportsRange: false,
      metadata: {},
    });

    assert.equal(requestMethod, "GET");
    assert.equal(requestRange, "bytes=0-0");
    assert.equal(result.status, "available");
    assert.equal(result.source.supportsRange, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("direct adapter falls back to ordinary GET when Range is rejected", async () => {
  const originalFetch = globalThis.fetch;
  let requestCount = 0;
  globalThis.fetch = (async () => {
    requestCount++;
    if (requestCount === 1) {
      return new Response("", { status: 400 });
    }
    return new Response("", {
      status: 200,
      headers: { "content-type": "video/mp4", "content-length": "100" },
    });
  }) as typeof fetch;

  try {
    const result = await new DirectMediaAdapter().validate({
      provider: "direct",
      playbackType: "direct",
      resolvedUrl: "https://example.com/video.mp4",
      supportsRange: false,
      metadata: {},
    });
    assert.equal(requestCount, 2);
    assert.equal(result.status, "available");
    assert.equal(result.source.supportsRange, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("direct adapter classifies non-media content as download-only", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response("", {
    status: 200,
    headers: { "content-type": "text/html" },
  })) as typeof fetch;

  try {
    const result = await new DirectMediaAdapter().validate({
      provider: "direct",
      playbackType: "direct",
      resolvedUrl: "https://example.com/download",
      supportsRange: false,
      metadata: {},
    });
    assert.equal(result.status, "unsupported");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
