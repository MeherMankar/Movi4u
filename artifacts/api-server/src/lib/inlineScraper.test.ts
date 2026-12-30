import test from "node:test";
import assert from "node:assert/strict";

// Suppress Redis connection attempts — they create 1.5s timers that block tests.
const previousRedisUrl = process.env.REDIS_URL;
process.env.REDIS_URL = "";

import { scrapeVegamoviez } from "./scrapers/vegamoviez";
import { scrapeHblinks } from "./scrapers/hblinks";
import { scrapeHubcloud } from "./scrapers/hubcloud";
import { scrapeHowBlogs } from "./scrapers/howblogs";
import { normalizeInlineSearchUrl, searchInlineSites } from "./inlineScraper";

if (previousRedisUrl === undefined) delete process.env.REDIS_URL;
else process.env.REDIS_URL = previousRedisUrl;

test("scrapeVegamoviez returns nexdrive links grouped under headings", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    return new Response(
      `<html><head><title>TestMovie (2024)</title></head><body><article>
<h5>1080p Hindi</h5>
<p><a href="https://nexdrive.beer/abc123"><button>Download Now</button></a></p>
<p><a href="https://nexdrive.beer/xyz789"><button>Download Now</button></a></p>
</article></body></html>`,
      { status: 200, headers: { "Content-Type": "text/html" } },
    );
  }) as typeof fetch;

  try {
    const result = await scrapeVegamoviez("https://vegamoviez.im/testmovie-2024/");
    assert.equal(result.success, true);
    if (!result.success) return;
    assert.equal(result.service, "vegamoviez");
    assert.equal(result.links.length, 2);
    assert.equal(result.links[0].url, "https://nexdrive.beer/abc123");
    assert.equal(result.links[0].quality, "1080p");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("scrapeHblinks returns hubcloud links and skips internal/ad links", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    return new Response(
      `<html><body><article>
<a href="https://hubcloud.ist/drive/file1">HubCloud 1080p</a>
<a href="https://hubcloud.ist/drive/file2">HubCloud 720p</a>
<a href="https://hblinks.lol/">Home</a>
</article></body></html>`,
      { status: 200, headers: { "Content-Type": "text/html" } },
    );
  }) as typeof fetch;

  try {
    const result = await scrapeHblinks("https://hblinks.lol/archives/testmovie-2024/");
    assert.equal(result.success, true);
    if (!result.success) return;
    assert.equal(result.service, "hblinks");
    assert.equal(result.links.length, 2);
    assert.equal(result.links[0].url, "https://hubcloud.ist/drive/file1");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("scrapeHowBlogs extracts unique public provider links and ignores unrelated anchors", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(
    `<html><body>
<a href="https://new3.drivehub.dad/file/3960054&#10;">https://new3.drivehub.dad/file/3960054</a>
<a href="https://new3.drivehub.dad/file/3960054">duplicate</a>
<a href="https://hubcloud.mov/drive/3hsjll131aa2w2w">HubCloud</a>
<a href="https://new3.multicloudlinks.com/view/vf85w7">MultiCloudLinks</a>
<a href="https://dl1.drivenext.cfd/dl/jhq8663">DriveNext</a>
<a href="https://gdflix.vip/file/XU34XuXv9Dgpjgn">GDFLIX</a>
<a href="https://example.com/unrelated">Unrelated</a>
<a href="https://drivehub.attacker.example/file/ignored">Spoofed host</a>
</body></html>`,
    { status: 200, headers: { "Content-Type": "text/html" } },
  )) as typeof fetch;

  try {
    const result = await scrapeHowBlogs("https://howblogs.xyz/59b65f");
    assert.equal(result.success, true);
    if (!result.success) return;
    assert.equal(result.service, "howblogs");
    assert.deepEqual(result.links.map((link) => link.url), [
      "https://new3.drivehub.dad/file/3960054",
      "https://hubcloud.mov/drive/3hsjll131aa2w2w",
      "https://new3.multicloudlinks.com/view/vf85w7",
      "https://dl1.drivenext.cfd/dl/jhq8663",
      "https://gdflix.vip/file/XU34XuXv9Dgpjgn",
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("scrapeHubcloud uses the initial page's media filename for TMDB metadata", async () => {
  const originalFetch = globalThis.fetch;
  let requestCount = 0;
  globalThis.fetch = (async () => {
    requestCount += 1;
    const body = requestCount === 1
      ? `<html><head><title>Test.Film.2024.1080p.mkv</title></head><body>
<script>var url = "https://gamerxyt.com/hubcloud.php?id=123";</script></body></html>`
      : `<html><head><title>Download links</title></head><body>
<a href="https://cdn.example/test-film.mkv">Download [FSL]</a></body></html>`;
    return new Response(body, { status: 200, headers: { "Content-Type": "text/html" } });
  }) as typeof fetch;

  try {
    const result = await scrapeHubcloud("https://hubcloud.mov/box/test");
    assert.equal(result.success, true);
    if (!result.success) return;
    assert.equal(result.fileName, "Test.Film.2024.1080p.mkv");
    assert.equal(result.links[0].fileName, "Test.Film.2024.1080p.mkv");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("normalizes relative internal scraper pages to absolute URLs", () => {
  assert.equal(
    normalizeInlineSearchUrl("/download-captain-america/", "https://vegamoviez.im"),
    "https://vegamoviez.im/download-captain-america/",
  );
});

test("preserves absolute internal scraper URLs", () => {
  assert.equal(
    normalizeInlineSearchUrl("https://hblinks.lol/archives/121048", "https://hblinks.lol"),
    "https://hblinks.lol/archives/121048",
  );
});

test("rejects non-http internal scraper URLs", () => {
  assert.equal(normalizeInlineSearchUrl("javascript:alert(1)", "https://vegamoviez.im"), "");
});

test("inline search covers FZBypass sites and balances hits across providers", async () => {
  const originalFetch = globalThis.fetch;
  const requestedHosts = new Set<string>();
  globalThis.fetch = (async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    requestedHosts.add(url.hostname);
    if (url.hostname === "new18.hdhub4u.cl" && url.pathname === "/wp-json/wp/v2/posts") {
      return Response.json([{
        link: "https://new18.hdhub4u.cl/hridayam-2022/",
        title: { rendered: "Hridayam (2022)" },
      }]);
    }
    if (url.hostname === "vegamoviez.im" && url.pathname === "/ts-search.php") {
      return Response.json({
        hits: [{
          document: {
            permalink: "/hridayam-2022/",
            post_title: "Hridayam (2022) [Hindi-English] 1080p - VegaMovieZ.TV",
          },
        }],
      });
    }
    if (url.hostname === "webfind.filmyflydla.space") {
      return Response.json({
        results: [{ filmyfly: "42", title: "Hridayam (2022)" }],
      });
    }
    if (url.hostname === "e16.extraflix.mobi") {
      return Response.json({
        hits: [{ document: { u: "/hridayam-2022/", t: "Hridayam (2022)" } }],
      });
    }
    if (url.hostname === "ddl.dudux.lol") {
      return Response.json({
        items: [{ slug: "hridayam-2022", title: "Hridayam (2022)", releaseDate: "2022-01-01" }],
      });
    }
    if (url.hostname === "hblinks.lol") {
      return Response.json([{
        link: "https://hblinks.lol/archives/hridayam-2022/",
        title: { rendered: "Hridayam (2022)" },
      }]);
    }
    if (url.hostname === "4khdhub.one") {
      return new Response(
        `<article><h2><a href="/hridayam-2022/">Hridayam (2022)</a></h2></article>`,
        { status: 200, headers: { "Content-Type": "text/html" } },
      );
    }
    if ([
      "hdwebmovies.live",
      "bollyflix.gd",
      "movies4u.garden",
      "new7.skymovieshd.clinic",
      "rogmovies.hair",
    ].includes(url.hostname)) {
      return new Response(
        `<article><h2><a href="/hridayam-2022/">Hridayam (2022)</a></h2></article>`,
        { status: 200, headers: { "Content-Type": "text/html" } },
      );
    }
    return new Response("", { status: 404 });
  }) as typeof fetch;

  try {
    const results = await searchInlineSites("Hridayam", "2022");
    assert.deepEqual(results.map((hit) => hit.site), [
      "hdhub4u",
      "vegamoviez",
      "extraflix",
      "filmyfly",
      "4khdhub",
      "hdwebmovies",
      "bollyflix",
      "movies4u",
      "skymovieshd",
      "rogmovies",
      "dudux",
      "hblinks",
    ]);
    assert.equal(results.length, 12);
    assert.equal(results[1].clean_title, "hridayam (2022)");
    for (const host of [
      "new18.hdhub4u.cl",
      "vegamoviez.im",
      "e16.extraflix.mobi",
      "webfind.filmyflydla.space",
      "4khdhub.one",
      "hdwebmovies.live",
      "bollyflix.gd",
      "movies4u.garden",
      "new7.skymovieshd.clinic",
      "ddl.dudux.lol",
      "rogmovies.hair",
      "hblinks.lol",
    ]) {
      assert.equal(requestedHosts.has(host), true, `expected inline search request to ${host}`);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
