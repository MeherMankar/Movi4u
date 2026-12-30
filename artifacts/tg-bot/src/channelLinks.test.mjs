import test from "node:test";
import assert from "node:assert/strict";
import {
  extractDdlProviderUrls,
  extractMessageUrls,
  ingestCatalogLink,
  ingestChannelLink,
  ingestMessageLinks,
  discoverAdditionalQualities,
  refreshProviderLinks,
  resolveBotIngestApiBaseUrl,
} from "./channelLinks.mjs";

test("uses Heroku's internal API port for bot ingestion by default", () => {
  assert.equal(resolveBotIngestApiBaseUrl({
    DYNO: "web.1",
    PORT: "45678",
    API_BASE_URL: "https://public.example/api",
  }), "http://127.0.0.1:45678/api");
});

test("allows an explicit bot-ingest API URL override on Heroku", () => {
  assert.equal(resolveBotIngestApiBaseUrl({
    DYNO: "web.1",
    PORT: "45678",
    BOT_INGEST_API_BASE_URL: "https://api.internal.example/api/",
    API_BASE_URL: "https://public.example/api",
  }), "https://api.internal.example/api");
});

test("uses API_BASE_URL for local bot ingestion when not on Heroku", () => {
  assert.equal(resolveBotIngestApiBaseUrl({
    PORT: "45678",
    API_BASE_URL: "http://localhost:9000/api/",
  }), "http://localhost:9000/api");
});

test("refreshes all links for a provider through the authenticated bot API", async () => {
  let request;
  const result = await refreshProviderLinks("vcloud", {
    apiBaseUrl: "https://api.example/api/",
    botIngestKey: "test-key",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return new Response(JSON.stringify({ matched: 4, updated: 4, failed: 0 }), { status: 200 });
    },
  });

  assert.equal(request.url, "https://api.example/api/bot/download-links");
  assert.equal(request.options.method, "POST");
  assert.equal(request.options.headers["X-Bot-Key"], "test-key");
  assert.deepEqual(JSON.parse(request.options.body), { provider: "vcloud" });
  assert.deepEqual(result, { matched: 4, updated: 4, failed: 0 });
});

test("discovers more qualities through source refresh when the catalog has one quality", async () => {
  let request;
  const result = await discoverAdditionalQualities("media-1", [{ quality: "2160p" }], {
    apiBaseUrl: "https://api.example/api",
    botIngestKey: "test-key",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return new Response(JSON.stringify({ added: 3, skipped: 1, failed: 0 }), { status: 200 });
    },
  });

  assert.equal(request.url, "https://api.example/api/bot/refresh-sources");
  assert.deepEqual(JSON.parse(request.options.body), { mediaId: "media-1" });
  assert.deepEqual(result, { status: "completed", added: 3, skipped: 1, failed: 0 });
});

test("skips quality discovery when the catalog already has multiple qualities", async () => {
  let requested = false;
  const result = await discoverAdditionalQualities("media-1", [
    { quality: "2160p" },
    { quality: "1080p" },
  ], {
    apiBaseUrl: "https://api.example/api",
    botIngestKey: "test-key",
    fetchImpl: async () => {
      requested = true;
      return new Response(JSON.stringify({ added: 0, skipped: 0, failed: 0 }), { status: 200 });
    },
  });

  assert.deepEqual(result, { status: "skipped", reason: "multiple-qualities" });
  assert.equal(requested, false);
});

test("treats 2K and 1440p as the same quality for discovery", async () => {
  let requested = false;
  const result = await discoverAdditionalQualities("media-1", [
    { quality: "2K" },
    { quality: "1440p" },
  ], {
    apiBaseUrl: "https://api.example/api",
    botIngestKey: "test-key",
    fetchImpl: async () => {
      requested = true;
      return new Response(JSON.stringify({ added: 0, skipped: 0, failed: 0 }), { status: 200 });
    },
  });

  assert.deepEqual(result, { status: "completed", added: 0, skipped: 0, failed: 0 });
  assert.equal(requested, true);
});

test("extracts and deduplicates URLs from text and Telegram URL entities", () => {
  const text = "Download https://host.example/file?id=1, and https://host.example/file?id=1";
  assert.deepEqual(extractMessageUrls({
    message: text,
    entities: [{
      className: "MessageEntityUrl",
      offset: 9,
      length: "https://host.example/file?id=1".length,
    }],
  }), ["https://host.example/file?id=1"]);
});

test("extracts hidden text-URL entity targets and excludes Telegram links", () => {
  assert.deepEqual(extractMessageUrls({
    message: "Files and channel post",
    entities: [
      { className: "MessageEntityTextUrl", offset: 0, url: "https://files.example/movie" },
      { className: "MessageEntityTextUrl", offset: 10, url: "https://t.me/channel/42" },
    ],
  }), ["https://files.example/movie"]);
});

test("extracts embedded Telegram Bot API links from messages and captions", () => {
  const messageText = "Download: Click Here";
  const caption = "Mirror: Click Here";
  assert.deepEqual(extractMessageUrls({
    text: messageText,
    entities: [{
      type: "text_link",
      offset: messageText.indexOf("Click Here"),
      length: "Click Here".length,
      url: "https://files.example/message",
    }],
  }), ["https://files.example/message"]);

  assert.deepEqual(extractMessageUrls({
    caption,
    caption_entities: [{
      type: "text_link",
      offset: caption.indexOf("Click Here"),
      length: "Click Here".length,
      url: "https://files.example/caption",
    }],
  }), ["https://files.example/caption"]);
});

test("extracts every URL from a message without an artificial count limit", () => {
  const urls = Array.from(
    { length: 25 },
    (_, index) => `https://host.example/file/${index + 1}`,
  );
  assert.deepEqual(extractMessageUrls({ text: urls.join("\n") }), urls);
});

test("extracts all mirror links from a multi-link post", () => {
  const text = [
    "[Ray Gunn (2026)](https://e15.extraflix.mobi/ray-gunn-2026/)",
    "[DriveHub](https://new3.drivehub.dad/file/2514719)",
    "[HubDrive](https://hubdrive.blog/file/2077529412)",
    "[DriveHub](https://new3.drivehub.dad/file/6896572)",
    "[HubDrive](https://hubdrive.blog/file/2205151092)",
    "[DriveHub](https://new3.drivehub.dad/file/6069347)",
    "[HubDrive](https://hubdrive.blog/file/2812422703)",
    "[DriveHub](https://new3.drivehub.dad/file/1676925)",
    "[HubDrive](https://hubdrive.blog/file/2398222611)",
    "[DriveHub](https://new3.drivehub.dad/file/9671926)",
    "[HubDrive](https://hubdrive.blog/file/5172979154)",
  ].join("\n");

  assert.deepEqual(extractMessageUrls({ text }), [
    "https://e15.extraflix.mobi/ray-gunn-2026/",
    "https://new3.drivehub.dad/file/2514719",
    "https://hubdrive.blog/file/2077529412",
    "https://new3.drivehub.dad/file/6896572",
    "https://hubdrive.blog/file/2205151092",
    "https://new3.drivehub.dad/file/6069347",
    "https://hubdrive.blog/file/2812422703",
    "https://new3.drivehub.dad/file/1676925",
    "https://hubdrive.blog/file/2398222611",
    "https://new3.drivehub.dad/file/9671926",
    "https://hubdrive.blog/file/5172979154",
  ]);
});

test("selects only DDL provider pages from a mixed site and mirror post", () => {
  const message = {
    text: [
      "New on HDHub4u https://new18.hdhub4u.cl/title/",
      "480p https://hubcloud.mov/box/first ➙ file.mkv",
      "FSL https://files.example.r2.cloudflarestorage.com/first?sig=abc",
      "Pixeldrain https://pixeldrain.dev/u/abc123",
      "Buzz Server https://fuckingfast.net/abc123",
      "Gofile https://gofile.io/d/abc123",
      "1080p https://hubcloud.mov/box/second",
      "HowBlogs https://howblogs.xyz/link/abc123",
    ].join("\n"),
  };

  assert.deepEqual(extractDdlProviderUrls(message), [
    "https://hubcloud.mov/box/first",
    "https://hubcloud.mov/box/second",
    "https://howblogs.xyz/link/abc123",
  ]);
});

test("posts channel links to the authenticated API ingest endpoint", async () => {
  let request;
  const result = await ingestChannelLink("https://files.example/movie", {
    apiBaseUrl: "http://127.0.0.1:8080/api/",
    botIngestKey: "test-key",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return {
        ok: true,
        status: 201,
        json: async () => ({
          media: { title: "Movie" },
          bypass: { service: "test-host" },
        }),
      };
    },
  });

  assert.equal(request.url, "http://127.0.0.1:8080/api/bot/ingest");
  assert.equal(request.options.headers["X-Bot-Key"], "test-key");
  assert.deepEqual(JSON.parse(request.options.body), { url: "https://files.example/movie" });
  assert.deepEqual(result, { skipped: false, title: "Movie", bypassService: "test-host" });
});

test("ingests catalog links through the authenticated API and preserves source details", async () => {
  let request;
  const result = await ingestCatalogLink("https://hubcloud.mov/box/example", {
    apiBaseUrl: "http://127.0.0.1:8080/api/",
    botIngestKey: "test-key",
    mediaType: "movie",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return {
        ok: true,
        status: 201,
        json: async () => ({
          media: { title: "Test Film", tmdbId: 123 },
          bypass: { service: "hubcloud", resolvedLinks: 1 },
          sources: { saved: [{ id: "source-1" }], skipped: [] },
        }),
      };
    },
  });

  assert.equal(request.url, "http://127.0.0.1:8080/api/bot/ingest");
  assert.equal(request.options.headers["X-Bot-Key"], "test-key");
  assert.deepEqual(JSON.parse(request.options.body), {
    url: "https://hubcloud.mov/box/example",
    mediaType: "movie",
  });
  assert.equal(result.media.title, "Test Film");
  assert.equal(result.sources.saved[0].id, "source-1");
});

test("truncates long Telegram captions to the API title-hint limit", async () => {
  let requestBody;
  await ingestChannelLink("https://files.example/movie", {
    apiBaseUrl: "http://127.0.0.1:8080/api",
    botIngestKey: "test-key",
    titleHint: "A".repeat(1500),
    fetchImpl: async (_url, options) => {
      requestBody = JSON.parse(options.body);
      return {
        ok: true,
        status: 201,
        json: async () => ({ media: { title: "Movie" } }),
      };
    },
  });

  assert.equal(requestBody.titleHint.length, 1000);
});

test("sends only DDL provider links in a message to the authenticated API", async () => {
  const text = "Nakhrewaalii (2024)\nDriveHub: Click Here; HubDrive: Click Here";
  const firstLabelOffset = text.indexOf("Click Here");
  const message = {
    text,
    entities: [
      {
        type: "text_link",
        offset: firstLabelOffset,
        length: "Click Here".length,
        url: "https://drivehub.example/one",
      },
      {
        type: "text_link",
        offset: text.indexOf("Click Here", firstLabelOffset + 1),
        length: "Click Here".length,
        url: "https://hubdrive.example/two",
      },
    ],
  };
  const postedUrls = [];
  const postedBodies = [];
  const outcomes = await ingestMessageLinks(message, {
    apiBaseUrl: "http://127.0.0.1:8080/api",
    botIngestKey: "test-key",
    fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body);
      postedUrls.push(body.url);
      postedBodies.push(body);
      return {
        ok: true,
        status: 201,
        json: async () => ({
          media: { title: "Movie" },
          bypass: { service: "test-host" },
        }),
      };
    },
  });

  assert.deepEqual(postedUrls, [
    "https://drivehub.example/one",
    "https://hubdrive.example/two",
  ]);
  assert.ok(postedBodies.every((body) => body.titleHint === text));
  assert.equal(outcomes.length, 2);
  assert.ok(outcomes.every((outcome) => outcome.result?.title === "Movie"));
});

test("ingests provider links with bounded concurrency while preserving their order", async () => {
  const urls = [
    "https://hubcloud.example/one",
    "https://drivehub.example/two",
    "https://hubdrive.example/three",
    "https://appdrive.example/four",
  ];
  let activeRequests = 0;
  let maxActiveRequests = 0;
  const outcomes = await ingestMessageLinks({ text: urls.join("\n") }, {
    apiBaseUrl: "http://127.0.0.1:8080/api",
    botIngestKey: "test-key",
    fetchImpl: async (url) => {
      activeRequests++;
      maxActiveRequests = Math.max(maxActiveRequests, activeRequests);
      await new Promise((resolve) => setTimeout(resolve, url.includes("/one") ? 15 : 2));
      activeRequests--;
      return {
        ok: true,
        status: 201,
        json: async () => ({ media: { title: "Movie" } }),
      };
    },
  });

  assert.equal(maxActiveRequests, 2);
  assert.deepEqual(outcomes.map((outcome) => outcome.url), urls);
});

test("treats unsupported links as skipped and retries server failures", async () => {
  const skipped = await ingestChannelLink("https://unsupported.example", {
    apiBaseUrl: "http://localhost:8080/api",
    botIngestKey: "test-key",
    fetchImpl: async () => ({
      ok: false,
      status: 422,
      json: async () => ({ error: "Unsupported host" }),
    }),
  });
  assert.deepEqual(skipped, { skipped: true, reason: "Unsupported host" });

  await assert.rejects(ingestChannelLink("https://files.example/movie", {
    apiBaseUrl: "http://localhost:8080/api",
    botIngestKey: "test-key",
    fetchImpl: async () => ({
      ok: false,
      status: 502,
      json: async () => ({ error: "Bypass API unavailable" }),
    }),
  }), /Bypass API unavailable/);
});
