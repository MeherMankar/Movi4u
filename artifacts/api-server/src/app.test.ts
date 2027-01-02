import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { AddressInfo } from "node:net";
import app from "./app";
import {
  abortOnStreamClientDisconnect,
  reserveStreamSlot,
  releaseStreamSlot,
} from "./lib/streamLimiter";
import { isAllowedEmbedProbeUrl } from "./routes/vidlinkStream";

test("API responses include baseline security headers", async () => {
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/health`);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("x-frame-options"), "SAMEORIGIN");
    assert.equal(response.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
    assert.ok(response.headers.get("content-security-policy"));
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("embed probes only allow HTTPS URLs on configured provider hosts", () => {
  assert.equal(isAllowedEmbedProbeUrl("https://moviesapi.to/movie/550"), true);
  assert.equal(isAllowedEmbedProbeUrl("http://moviesapi.to/movie/550"), false);
  assert.equal(isAllowedEmbedProbeUrl("https://example.com/movie/550"), false);
  assert.equal(isAllowedEmbedProbeUrl("https://moviesapi.to.example.com/movie/550"), false);
});

test("embed probe rejects destinations outside the provider allowlist", async () => {
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  try {
    const target = new URL(`http://127.0.0.1:${address.port}/api/embed-probe`);
    target.searchParams.set("url", "https://example.com/");
    const response = await fetch(target);
    assert.equal(response.status, 400);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("catalog finds a typoed title from TMDB word matches without IMDbKit", async () => {
  const originalFetch = globalThis.fetch;
  const previousTmdbKey = process.env.TMDB_API_KEY;
  const previousImdbKit = process.env.IMDBKIT_ENABLED;
  process.env.TMDB_API_KEY = "test-key";
  process.env.IMDBKIT_ENABLED = "false";
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "api.themoviedb.org") return originalFetch(input, init);

    const results = url.searchParams.get("query") === "pirates"
      ? [
          { id: 21, title: "Pirates of the Caribbean: The Curse of the Black Pearl", release_date: "2003-07-09" },
          { id: 22, title: "Pirates of the Caribbean: Dead Man's Chest", release_date: "2006-07-06" },
          { id: 23, title: "The Pirate Movie", release_date: "1982-08-06" },
        ]
      : [];
    return new Response(JSON.stringify({ results }), {
      headers: { "content-type": "application/json" },
    });
  };

  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  try {
    const response = await originalFetch(
      `http://127.0.0.1:${address.port}/api/catalog?type=movie&query=${encodeURIComponent("pirates of the carabian")}`,
    );
    assert.equal(response.status, 200);
    const body = await response.json() as { results: Array<{ title: string }> };
    assert.deepEqual(body.results.map((result) => result.title), [
      "Pirates of the Caribbean: The Curse of the Black Pearl",
      "Pirates of the Caribbean: Dead Man's Chest",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousTmdbKey === undefined) delete process.env.TMDB_API_KEY;
    else process.env.TMDB_API_KEY = previousTmdbKey;
    if (previousImdbKit === undefined) delete process.env.IMDBKIT_ENABLED;
    else process.env.IMDBKIT_ENABLED = previousImdbKit;
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("Real-Debrid resolution rejects unauthenticated public requests", async () => {
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  try {
    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/resolve-stream?imdbId=tt0133093&type=movie`,
    );
    assert.equal(response.status, 401);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("stream limiter reserves unique slots instead of counting repeated keys once", () => {
  const previous = process.env.MAX_CONCURRENT_STREAMS;
  process.env.MAX_CONCURRENT_STREAMS = "1";
  const first = reserveStreamSlot();
  const second = reserveStreamSlot();
  assert.ok(first);
  assert.equal(second, null);
  if (first) releaseStreamSlot(first);
  if (previous === undefined) delete process.env.MAX_CONCURRENT_STREAMS;
  else process.env.MAX_CONCURRENT_STREAMS = previous;
});

test("aborting a playback response cancels its upstream work but normal completion does not", () => {
  const response = Object.assign(new EventEmitter(), { destroyed: false, writableEnded: false });
  const controller = new AbortController();
  const disconnect = abortOnStreamClientDisconnect(response, controller);

  response.emit("close");
  assert.equal(disconnect.disconnected(), true);
  assert.equal(controller.signal.aborted, true);
  disconnect.cleanup();

  const completedResponse = Object.assign(new EventEmitter(), { destroyed: false, writableEnded: true });
  const completedController = new AbortController();
  const completed = abortOnStreamClientDisconnect(completedResponse, completedController);
  completedResponse.emit("close");
  assert.equal(completed.disconnected(), false);
  assert.equal(completedController.signal.aborted, false);
  completed.cleanup();

  const alreadyClosedResponse = Object.assign(new EventEmitter(), { destroyed: true, writableEnded: false });
  const alreadyClosedController = new AbortController();
  const alreadyClosed = abortOnStreamClientDisconnect(alreadyClosedResponse, alreadyClosedController);
  assert.equal(alreadyClosed.disconnected(), true);
  assert.equal(alreadyClosedController.signal.aborted, true);
  alreadyClosed.cleanup();
});

test("indexed media route validates advanced filters before querying the catalog", async () => {
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/indexed-media?year=20`);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: "Invalid year filter." });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("indexed media route rejects invalid season, episode, and tag filters", async () => {
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  try {
    const invalidFilters = [
      ["season=0", "Invalid season filter."],
      ["episode=1000", "Invalid episode filter."],
      [`tag=${"a".repeat(65)}`, "Tag filter must be 64 characters or fewer."],
    ];
    for (const [filter, expectedError] of invalidFilters) {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/indexed-media?${filter}`);
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), { error: expectedError });
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("FZ search status route validates queries and reports an idle job", async () => {
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  try {
    const invalid = await fetch(`http://127.0.0.1:${address.port}/api/fzsearch/status?query=movie&type=other`);
    assert.equal(invalid.status, 400);

    const status = await fetch(
      `http://127.0.0.1:${address.port}/api/fzsearch/status?query=status-route-test-${Date.now()}`,
    );
    assert.equal(status.status, 200);
    const body = await status.json() as { status?: string };
    assert.ok(["unknown", "not_configured"].includes(body.status ?? ""));
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test("HLS proxy rewrites segment URLs and preserves byte-range responses", async () => {
  const originalFetch = globalThis.fetch;
  let forwardedRange = "";
  let forwardedIfRange = "";
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "1.1.1.1") {
      if (url.pathname === "/hls/master.m3u8") {
        return new Response(
          "#EXTM3U\n#EXT-X-MAP:URI=\"../init.mp4\"\n#EXT-X-BYTERANGE:2@10\nsegment.ts\n#EXT-X-ENDLIST\n",
          { headers: { "content-type": "application/vnd.apple.mpegurl" } },
        );
      }
      forwardedRange = new Headers(init?.headers).get("range") || "";
      forwardedIfRange = new Headers(init?.headers).get("if-range") || "";
      return new Response(new Uint8Array([1, 2]), {
        status: 206,
        headers: {
          "accept-ranges": "bytes",
          "content-range": "bytes 10-11/100",
          "content-type": "video/mp2t",
        },
      });
    }
    return originalFetch(input, init);
  };

  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    const playlistResponse = await originalFetch(
      `${baseUrl}/api/hls-proxy?url=${encodeURIComponent("https://1.1.1.1/hls/master.m3u8")}`,
    );
    assert.equal(playlistResponse.status, 200);
    const playlist = await playlistResponse.text();
    assert.ok(playlist.includes(encodeURIComponent("https://1.1.1.1/init.mp4")));
    assert.ok(playlist.includes(encodeURIComponent("https://1.1.1.1/hls/segment.ts")));

    const segmentResponse = await originalFetch(
      `${baseUrl}/api/hls-proxy?url=${encodeURIComponent("https://1.1.1.1/hls/segment.ts")}`,
      { headers: { Range: "bytes=10-11", "If-Range": '"segment-etag"' } },
    );
    assert.equal(segmentResponse.status, 206);
    assert.equal(segmentResponse.headers.get("content-range"), "bytes 10-11/100");
    assert.equal(segmentResponse.headers.get("accept-ranges"), "bytes");
    assert.deepEqual([...new Uint8Array(await segmentResponse.arrayBuffer())], [1, 2]);
    assert.equal(forwardedRange, "bytes=10-11");
    assert.equal(forwardedIfRange, '"segment-etag"');
  } finally {
    globalThis.fetch = originalFetch;
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
