import test from "node:test";
import assert from "node:assert/strict";
import { extractMessageUrls, ingestChannelLink } from "./channelLinks.mjs";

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

test("limits the number of URLs extracted from one message", () => {
  assert.deepEqual(extractMessageUrls({
    text: "https://one.example https://two.example https://three.example",
  }, 2), ["https://one.example/", "https://two.example/"]);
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
