import test from "node:test";
import assert from "node:assert/strict";
import {
  canStreamTelegramSource,
  DirectMediaAdapter,
  requiresProviderPageResolution,
  TelegramMediaAdapter,
} from "./sourceAdapters";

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

test("direct adapter resolution honors an aborted playback signal", async () => {
  const controller = new AbortController();
  controller.abort(new Error("Playback request timed out."));

  await assert.rejects(
    new DirectMediaAdapter().resolve("https://example.com/movie.mp4", "", { signal: controller.signal }),
    /Playback request timed out/,
  );
});

test("telegram adapter requires an explicit Telegram reference", () => {
  const adapter = new TelegramMediaAdapter();
  assert.equal(adapter.canResolve("telegram:channel:-100123:42"), true);
  assert.equal(adapter.canResolve("https://t.me/c/123/42"), false);
});

test("Telegram Bot API streaming needs no userbot credentials or session", async () => {
  const originalToken = process.env.TELEGRAM_BOT_TOKEN;
  const originalEnabled = process.env.ENABLE_TELEGRAM_STREAMING;
  const originalApiId = process.env.TELEGRAM_API_ID;
  const originalApiHash = process.env.TELEGRAM_API_HASH;
  const originalSession = process.env.TELEGRAM_USERBOT_SESSION;
  const originalFetch = globalThis.fetch;
  process.env.TELEGRAM_BOT_TOKEN = "test-bot-token";
  delete process.env.ENABLE_TELEGRAM_STREAMING;
  delete process.env.TELEGRAM_API_ID;
  delete process.env.TELEGRAM_API_HASH;
  delete process.env.TELEGRAM_USERBOT_SESSION;
  globalThis.fetch = (async () => Response.json({
    ok: true,
    result: { file_path: "videos/movie.mp4", file_size: 1024 },
  })) as typeof fetch;

  try {
    const adapter = new TelegramMediaAdapter();
    const source = await adapter.resolve("telegram:channel:-100123:42", "", {
      telegramFileId: "bot-api-file-id",
      fileSize: 1024,
    });
    const result = await adapter.validate(source);

    assert.equal(canStreamTelegramSource({ telegramFileId: "bot-api-file-id" }), true);
    assert.equal(source.metadata.transport, "bot-api");
    assert.equal(result.status, "available");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = originalToken;
    if (originalEnabled === undefined) delete process.env.ENABLE_TELEGRAM_STREAMING;
    else process.env.ENABLE_TELEGRAM_STREAMING = originalEnabled;
    if (originalApiId === undefined) delete process.env.TELEGRAM_API_ID;
    else process.env.TELEGRAM_API_ID = originalApiId;
    if (originalApiHash === undefined) delete process.env.TELEGRAM_API_HASH;
    else process.env.TELEGRAM_API_HASH = originalApiHash;
    if (originalSession === undefined) delete process.env.TELEGRAM_USERBOT_SESSION;
    else process.env.TELEGRAM_USERBOT_SESSION = originalSession;
  }
});

test("Telegram Bot API file-size limits surface an actionable playback error", async () => {
  const originalToken = process.env.TELEGRAM_BOT_TOKEN;
  const originalEnabled = process.env.ENABLE_TELEGRAM_STREAMING;
  const originalFetch = globalThis.fetch;
  process.env.TELEGRAM_BOT_TOKEN = "test-bot-token";
  delete process.env.ENABLE_TELEGRAM_STREAMING;
  globalThis.fetch = (async () => Response.json({
    ok: false,
    description: "Bad Request: file is too big",
  }, { status: 400 })) as typeof fetch;

  try {
    const adapter = new TelegramMediaAdapter();
    const source = await adapter.resolve("telegram:channel:-100123:42", "", {
      telegramFileId: "bot-api-file-id",
      fileSize: 1024 * 1024 * 100,
    });
    const result = await adapter.validate(source);

    assert.equal(result.status, "unsupported");
    assert.match(String(result.source.metadata.streamingError), /local Bot API server/);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = originalToken;
    if (originalEnabled === undefined) delete process.env.ENABLE_TELEGRAM_STREAMING;
    else process.env.ENABLE_TELEGRAM_STREAMING = originalEnabled;
  }
});

test("large Telegram Bot API files can use bot-token MTProto without a userbot session", async () => {
  const originalToken = process.env.TELEGRAM_BOT_TOKEN;
  const originalApiId = process.env.TELEGRAM_API_ID;
  const originalApiHash = process.env.TELEGRAM_API_HASH;
  const originalEnabled = process.env.ENABLE_TELEGRAM_STREAMING;
  const originalFetch = globalThis.fetch;
  process.env.TELEGRAM_BOT_TOKEN = "test-bot-token";
  process.env.TELEGRAM_API_ID = "12345";
  process.env.TELEGRAM_API_HASH = "test-api-hash";
  delete process.env.ENABLE_TELEGRAM_STREAMING;
  globalThis.fetch = (async () => Response.json({
    ok: false,
    description: "Bad Request: file is too big",
  }, { status: 400 })) as typeof fetch;

  try {
    const adapter = new TelegramMediaAdapter();
    const source = await adapter.resolve("telegram:channel:-100123:42", "", {
      telegramFileId: "bot-api-file-id",
      fileSize: 1024 * 1024 * 100,
    });
    const result = await adapter.validate(source);

    assert.equal(canStreamTelegramSource({}), true);
    assert.equal(result.status, "available");
    assert.equal(result.source.metadata.transport, "bot-mtproto");

    const legacySource = await adapter.resolve("telegram:channel:-100123:43");
    const legacyResult = await adapter.validate(legacySource);
    assert.equal(legacySource.metadata.transport, "bot-mtproto");
    assert.equal(legacyResult.status, "available");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = originalToken;
    if (originalApiId === undefined) delete process.env.TELEGRAM_API_ID;
    else process.env.TELEGRAM_API_ID = originalApiId;
    if (originalApiHash === undefined) delete process.env.TELEGRAM_API_HASH;
    else process.env.TELEGRAM_API_HASH = originalApiHash;
    if (originalEnabled === undefined) delete process.env.ENABLE_TELEGRAM_STREAMING;
    else process.env.ENABLE_TELEGRAM_STREAMING = originalEnabled;
  }
});

test("known file-host landing pages require bypass resolution", () => {
  assert.equal(requiresProviderPageResolution("https://buzzheavier.com/abc"), true);
  assert.equal(requiresProviderPageResolution("https://www.vikingfile.com/file/abc"), true);
  assert.equal(requiresProviderPageResolution("https://howblogs.xyz/link/abc"), true);
  assert.equal(requiresProviderPageResolution("https://www.howblogs.xyz/link/abc"), true);
  assert.equal(requiresProviderPageResolution("https://nexdrive.fit/abc"), true);
  assert.equal(requiresProviderPageResolution("https://filesdl.example/abc"), true);
  assert.equal(requiresProviderPageResolution("https://drivehub.example/abc"), true);
  assert.equal(requiresProviderPageResolution("https://filebee.example/abc"), true);
  for (const host of [
    "appdrive", "drivefire", "hubcloud", "hubdrive", "katdrive", "gdtot",
    "gdshare", "gcloud", "filepress", "pressbee", "vifix", "dotflix",
    "dtflix", "eonmovies", "sharer", "toxcloud", "multiup", "multiup2",
    "goflix", "drivecloud",
  ]) {
    assert.equal(requiresProviderPageResolution(`https://${host}.example/file`), true, host);
  }
  assert.equal(requiresProviderPageResolution("https://example.com/movie.mkv"), false);
  assert.equal(requiresProviderPageResolution("https://buzzheavier.com.example.org/file"), false);
  assert.equal(requiresProviderPageResolution("https://filebee.example.org.attacker.net/file"), false);
  assert.equal(requiresProviderPageResolution("https://howblogs.xyz.attacker.net/link/abc"), false);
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
        "content-range": "bytes 0-0/12345",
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
    assert.equal(result.source.metadata.fileSize, 12345);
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
    assert.equal(result.source.metadata.fileSize, 100);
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
