import test from "node:test";
import assert from "node:assert/strict";

// Suppress Redis connection attempts — they create 1.5s timers that block tests.
const previousRedisUrl = process.env.REDIS_URL;
process.env.REDIS_URL = "";

import { scrapeVegamoviez } from "./scrapers/vegamoviez";
import { scrapeHblinks } from "./scrapers/hblinks";
import { normalizeInlineSearchUrl } from "./inlineScraper";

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
