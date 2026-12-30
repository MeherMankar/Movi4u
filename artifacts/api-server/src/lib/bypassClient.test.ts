import test from "node:test";
import assert from "node:assert/strict";

const previousBypassKey = process.env.BYPASS_API_KEY;
process.env.BYPASS_API_KEY = "test-key";
// FZ_PRIMARY hosts (gdflix, drivehub, …) route through FZBypassBot first —
// configure it so that routing path is exercised, with betafiles as fallback.
const previousFzUrl = process.env.FZBYPASS_API_URL;
const previousFzKey = process.env.FZBYPASS_API_KEY;
// Suppress Redis connection attempts — they create 1.5s timers that block tests.
const previousRedisUrl = process.env.REDIS_URL;
process.env.REDIS_URL = "";
process.env.FZBYPASS_API_URL = "https://fzbot.example/api";
process.env.FZBYPASS_API_KEY = "fz-test-key";
const { bypassUrl, isSupportedBypassHostLabel, isBypassResolverUrl } = await import("./bypassClient");
if (previousFzUrl === undefined) delete process.env.FZBYPASS_API_URL;
else process.env.FZBYPASS_API_URL = previousFzUrl;
if (previousFzKey === undefined) delete process.env.FZBYPASS_API_KEY;
else process.env.FZBYPASS_API_KEY = previousFzKey;
if (previousBypassKey === undefined) delete process.env.BYPASS_API_KEY;
else process.env.BYPASS_API_KEY = previousBypassKey;
if (previousRedisUrl === undefined) delete process.env.REDIS_URL;
else process.env.REDIS_URL = previousRedisUrl;

test("normalizes bypass file name, size, per-link quality and size", async () => {
  const originalFetch = globalThis.fetch;
  // gdflix is a FZ_PRIMARY host — mock returns the fzbypass response format first,
  // then the betafiles format for the fallback.
  let callCount = 0;
  globalThis.fetch = (async () => {
    callCount++;
    // First call: fzbypass — return ok:false to fall through to betafiles
    if (callCount === 1) {
      return new Response(JSON.stringify({ ok: false, error: "not found" }), {
        status: 200, headers: { "Content-Type": "application/json" },
      });
    }
    // Second call: betafiles
    return new Response(JSON.stringify({
      success: true,
      service: "gdflix",
      data: {
        file_name: "Por.Thozil.2023.1440p.SONY.WEB-DL.Tamil.mkv",
        file_size: "3.89GB",
        links: [
          { url: "https://downloads.example/file-1", name: "Instant DL", size: "3.89GB" },
          { url: "https://gofile.example/file-2", file_name: "Por.Thozil.1440p.mkv", quality: "1440p" },
        ],
      },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;

  try {
    const result = await bypassUrl("https://gdflix.dev/file/example", { force: true });
    assert.equal(result.success, true);
    if (!result.success) return;
    assert.equal(result.fileName, "Por.Thozil.2023.1440p.SONY.WEB-DL.Tamil.mkv");
    assert.equal(result.fileSize, "3.89GB");
    assert.equal(result.links[0].size, "3.89GB");
    assert.equal(result.links[1].fileName, "Por.Thozil.1440p.mkv");
    assert.equal(result.links[1].quality, "1440p");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("tries FZBypass for unrecognized HTTP hosts but not unsupported schemes", async () => {
  const originalFetch = globalThis.fetch;
  let requestCount = 0;
  globalThis.fetch = (async () => {
    requestCount += 1;
    return new Response("{}", { status: 200 });
  }) as typeof fetch;

  try {
    const unrecognized = await bypassUrl("https://example.com/file");
    const deceptiveSubdomain = await bypassUrl("https://gofile.io.attacker.example/file");
    const shortener = await bypassUrl("https://gplinks.com/example");
    const adLinkFly = await bypassUrl("https://shortner.example/example");
    const unsupportedScheme = await bypassUrl("javascript:alert(1)");

    assert.equal(unrecognized.success, false);
    assert.equal(deceptiveSubdomain.success, false);
    assert.equal(shortener.success, false);
    assert.equal(adLinkFly.success, false);
    assert.equal(unsupportedScheme.success, false);
    assert.equal(requestCount, 4);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("allows recognized provider hosts to reach the configured bypass API", async () => {
  const originalFetch = globalThis.fetch;
  let requestUrl = "";
  globalThis.fetch = (async (input) => {
    requestUrl = String(input);
    return new Response(JSON.stringify({
      success: true,
      service: "gofile",
      data: { links: ["https://downloads.example/file"] },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;

  try {
    const result = await bypassUrl("https://www.gofile.io/d/example");
    assert.equal(result.success, true);
    assert.equal(requestUrl, "https://api.betafiles.qzz.io/bypass");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("allows greenmotors.club to reach the configured bypass API", async () => {
  const originalFetch = globalThis.fetch;
  let requestUrl = "";
  globalThis.fetch = (async (input) => {
    requestUrl = String(input);
    return new Response(JSON.stringify({
      success: true,
      service: "test",
      data: { links: ["https://downloads.example/file"] },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;

  try {
    const result = await bypassUrl("https://greenmotors.club/example");
    assert.equal(result.success, true);
    assert.equal(requestUrl, "https://api.betafiles.qzz.io/bypass");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("resolves public HowBlogs results pages locally before using fallback services", async () => {
  const originalFetch = globalThis.fetch;
  const requestUrls: string[] = [];
  globalThis.fetch = (async (input) => {
    requestUrls.push(String(input));
    return new Response(
      `<html><body><a href="https://new3.drivehub.dad/file/3960054&#10;">DriveHub</a></body></html>`,
      { status: 200, headers: { "Content-Type": "text/html" } },
    );
  }) as typeof fetch;

  try {
    const result = await bypassUrl("https://howblogs.xyz/59b65f");
    assert.equal(result.success, true);
    if (!result.success) return;
    assert.equal(result.service, "howblogs");
    assert.deepEqual(result.links.map((link) => link.url), [
      "https://new3.drivehub.dad/file/3960054",
    ]);
    assert.deepEqual(requestUrls, ["https://howblogs.xyz/59b65f"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("reuses cached bypass results unless a force refresh is requested", async () => {
  const originalFetch = globalThis.fetch;
  let requestCount = 0;
  globalThis.fetch = (async () => {
    requestCount += 1;
    return new Response(JSON.stringify({
      success: true,
      service: "gofile",
      data: { links: ["https://downloads.example/cached-file"] },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;

  try {
    const url = "https://gofile.io/d/cache-test";
    await bypassUrl(url);
    await bypassUrl(url);
    await bypassUrl(url, { force: true });

    assert.equal(requestCount, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("allows VCloud provider links to reach the configured bypass API", async () => {
  const originalFetch = globalThis.fetch;
  let requestUrl = "";
  globalThis.fetch = (async (input) => {
    requestUrl = String(input);
    return new Response(JSON.stringify({
      success: true,
      service: "vcloud",
      data: { links: ["https://downloads.example/file.mp4"] },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;

  try {
    const result = await bypassUrl("https://vcloud.example/drive/test");
    assert.equal(result.success, true);
    assert.equal(requestUrl, "https://api.betafiles.qzz.io/bypass");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("allows FileBee provider links to reach the configured bypass API", async () => {
  const originalFetch = globalThis.fetch;
  let requestUrl = "";
  globalThis.fetch = (async (input) => {
    requestUrl = String(input);
    return new Response(JSON.stringify({
      success: true,
      service: "filebee",
      data: { links: ["https://downloads.example/file.mp4"] },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;

  try {
    const result = await bypassUrl("https://filebee.example/drive/test");
    assert.equal(result.success, true);
    assert.equal(requestUrl, "https://api.betafiles.qzz.io/bypass");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("allows FileSDL and DriveHub links to reach the configured bypass API", async () => {
  const originalFetch = globalThis.fetch;
  const requestedUrls: string[] = [];
  globalThis.fetch = (async (input) => {
    requestedUrls.push(String(input));
    // primary bypass API is attempted before FZBypass
    if (String(input).includes("fzbypass") || String(input).includes("onrender") || String(input).includes("fzbot.example")) {
      return new Response(JSON.stringify({ ok: false, error: "not found" }), {
        status: 200, headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({
      success: true,
      service: "test",
      data: { links: ["https://downloads.example/file.mp4"] },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;

  try {
    const fileSdl = await bypassUrl("https://filesdl.example/download/test");
    const driveHub = await bypassUrl("https://drivehub.example/file/test");
    assert.equal(fileSdl.success, true);
    assert.equal(driveHub.success, true);
    // both filesdl and drivehub go through betafiles before FZBypass
    const betafilesCalls = requestedUrls.filter((u) => u.includes("betafiles") || u.includes("api.betafiles"));
    assert.ok(betafilesCalls.length >= 2, `Expected at least 2 betafiles calls, got: ${JSON.stringify(requestedUrls)}`);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("validates bypass host labels for provider-wide refresh requests", () => {
  assert.equal(isSupportedBypassHostLabel("vcloud"), true);
  assert.equal(isSupportedBypassHostLabel("filebee"), true);
  assert.equal(isSupportedBypassHostLabel("filesdl"), true);
  assert.equal(isSupportedBypassHostLabel("drivehub"), true);
  assert.equal(isSupportedBypassHostLabel("drivecloud"), true);
  assert.equal(isSupportedBypassHostLabel("gdtot"), true);
  assert.equal(isSupportedBypassHostLabel("sharer"), true);
  assert.equal(isSupportedBypassHostLabel("multiup2"), true);
  assert.equal(isSupportedBypassHostLabel("greenmotors"), true);
  assert.equal(isSupportedBypassHostLabel("buzzheavier"), true);
  assert.equal(isSupportedBypassHostLabel("hubcdn"), true);
  assert.equal(isSupportedBypassHostLabel("movies4u"), true);
  assert.equal(isSupportedBypassHostLabel("howblogs"), true);
  assert.equal(isSupportedBypassHostLabel("gplinks"), false);
  assert.equal(isSupportedBypassHostLabel("shortner"), false);
  assert.equal(isSupportedBypassHostLabel("earnlink"), false);
  assert.equal(isSupportedBypassHostLabel("example"), false);
  assert.equal(isBypassResolverUrl("https://www.vegamoviez.example/movie"), true);
  assert.equal(isBypassResolverUrl("https://www.howblogs.xyz/link/example"), true);
  assert.equal(isBypassResolverUrl("https://cdn.example/video.mkv"), false);
});

test("includes a bounded upstream response detail for non-JSON failures", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response("<html>upstream unavailable</html>", {
    status: 502,
    headers: { "Content-Type": "text/html" },
  })) as typeof fetch;

  try {
    // The error may come from betafiles (HTTP 502: upstream unavailable) or from
    // fzbypass fallback (non-JSON HTTP 502) depending on which path runs last.
    // Both must surface a 502-related error that propagates to the caller.
    await assert.rejects(
      bypassUrl("https://gofile.io/d/non-json-test", { force: true }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        return msg.includes("502") || msg.includes("upstream unavailable") || msg.includes("non-JSON");
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("uses and honors a caller-provided abort signal", async () => {
  const originalFetch = globalThis.fetch;
  const controller = new AbortController();
  let receivedSignal: AbortSignal | null | undefined;
  globalThis.fetch = ((_input, init) => {
    receivedSignal = init?.signal;
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    });
  }) as typeof fetch;

  try {
    const request = bypassUrl("https://gofile.io/d/example", {
      force: true,
      signal: controller.signal,
    });
    controller.abort(new Error("request deadline reached"));
    await assert.rejects(request, /request deadline reached/);
    assert.equal(receivedSignal, controller.signal);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
