import test from "node:test";
import assert from "node:assert/strict";
import { resolveBypassLinks } from "./bypassResolution";
import type { BypassLink, BypassResponse } from "./bypassClient";

function directResult(url: string, status: "available" | "unsupported") {
  return {
    status,
    source: {
      provider: "direct",
      playbackType: "direct" as const,
      resolvedUrl: status === "available" ? url : undefined,
      supportsRange: false,
      metadata: {},
    },
  };
}

test("follows multiple intermediate host pages until each direct link is found", async () => {
  const requests: string[] = [];
  const responses = new Map<string, BypassResponse>([
    ["https://vcloud.example/page", {
      success: true,
      service: "vcloud",
      links: [
        { url: "https://mirror.example/first", quality: "1080p" },
        { url: "https://mirror.example/second", quality: "720p" },
      ],
      executionTime: "",
    }],
    ["https://mirror.example/first", {
      success: true,
      service: "mirror",
      links: [{ url: "https://cdn.example/first.mp4" }],
      executionTime: "",
    }],
    ["https://mirror.example/second", {
      success: true,
      service: "mirror",
      links: [{ url: "https://cdn.example/second.mp4" }],
      executionTime: "",
    }],
  ]);
  const result = await resolveBypassLinks(
    [{ url: "https://vcloud.example/page", fileName: "Owned Test 1080p.mp4" }],
    {
      ensurePublic: async (url) => new URL(url),
      resolveDirect: async (url, quality) => {
        assert.ok(quality === "1080p" || quality === "720p" || quality === "");
        return directResult(url, url.endsWith(".mp4") ? "available" : "unsupported");
      },
      bypass: async (url) => {
        requests.push(url);
        const response = responses.get(url);
        if (!response) throw new Error("Missing mock response.");
        return response;
      },
    },
  );

  assert.deepEqual(result.resolved.map(({ link }) => link.url), [
    "https://cdn.example/first.mp4",
    "https://cdn.example/second.mp4",
  ]);
  assert.deepEqual(result.resolved.map(({ link }) => link.quality), ["1080p", "720p"]);
  assert.equal(result.resolved[0].link.fileName, "Owned Test 1080p.mp4");
  assert.deepEqual(requests, [
    "https://vcloud.example/page",
    "https://mirror.example/first",
    "https://mirror.example/second",
  ]);
  assert.deepEqual(result.failed, []);
});

test("carries search-site provenance and release metadata through nested bypasses", async () => {
  const result = await resolveBypassLinks(
    [{
      url: "https://index.example/movie",
      name: "Movie.1080p.AMZN.WEB-DL.mkv",
      quality: "1080p",
      size: "2.5 GB",
      sourcePageUrl: "https://movies4u.example/movie",
      sourceSite: "Movies4u",
      sourceGroupKey: "movie|2024",
      releaseSource: "WEB-DL - Amazon",
    }],
    {
      ensurePublic: async (url) => new URL(url),
      resolveDirect: async (url) => directResult(
        url,
        url.endsWith(".mkv") ? "available" : "unsupported",
      ),
      bypass: async () => ({
        success: true,
        service: "mirror",
        links: [{ url: "https://cdn.example/Movie.1080p.mkv" }],
        executionTime: "",
      }),
    },
  );

  assert.equal(result.resolved.length, 1);
  assert.equal(result.resolved[0].link.quality, "1080p");
  assert.equal(result.resolved[0].link.size, "2.5 GB");
  assert.equal(result.resolved[0].link.sourcePageUrl, "https://movies4u.example/movie");
  assert.equal(result.resolved[0].link.sourceSite, "Movies4u");
  assert.equal(result.resolved[0].link.sourceGroupKey, "movie|2024");
  assert.equal(result.resolved[0].link.releaseSource, "WEB-DL - Amazon");
});

test("keeps the deepest recognized DDL provider page as the source reference", async () => {
  const indexUrl = "https://index.example/title";
  const appDriveUrl = "https://appdrive.example/file";
  const driveFireUrl = "https://drivefire.example/file";
  const result = await resolveBypassLinks(
    [{
      url: indexUrl,
      sourcePageUrl: indexUrl,
      sourceSite: "test-index",
    }],
    {
      ensurePublic: async (url) => new URL(url),
      resolveDirect: async (url) =>
        directResult(url, url.endsWith(".mp4") ? "available" : "unsupported"),
      bypass: async (url) => ({
        success: true,
        service: "test",
        links: [{
          url: url === indexUrl ? appDriveUrl : url === appDriveUrl
            ? driveFireUrl
            : "https://cdn.example/video.mp4",
        }],
        executionTime: "",
      }),
    },
  );

  assert.equal(result.resolved.length, 1);
  assert.equal(result.resolved[0].link.url, "https://cdn.example/video.mp4");
  assert.equal(result.resolved[0].link.sourcePageUrl, indexUrl);
  assert.equal(result.resolved[0].link.resolverPageUrl, driveFireUrl);
});

test("stops cyclic links and enforces a maximum bypass depth", async () => {
  const result = await resolveBypassLinks(
    [{ url: "https://page.example/one" }],
    {
      ensurePublic: async (url) => new URL(url),
      resolveDirect: async (url) => directResult(url, "unsupported"),
      bypass: async (url) => ({
        success: true,
        service: "test",
        links: [{ url: url.endsWith("/one") ? "https://page.example/two" : "https://page.example/one" }],
        executionTime: "",
      }),
      maxDepth: 1,
    },
  );
  assert.equal(result.resolved.length, 0);
  assert.equal(result.failed.length, 1);
  assert.match(result.failed[0].reason, /bypass steps/);
});

test("rejects links that fail the public destination check", async () => {
  const result = await resolveBypassLinks(
    [{ url: "http://127.0.0.1/admin" }],
    {
      ensurePublic: async () => { throw new Error("Private network destinations are not allowed."); },
      resolveDirect: async (url) => directResult(url, "available"),
      bypass: async () => { throw new Error("Must not bypass a private URL."); },
    },
  );
  assert.deepEqual(result.resolved, []);
  assert.match(result.failed[0].reason, /Private network/);
});
