import test from "node:test";
import assert from "node:assert/strict";

test("searches built-in scrapers before falling back to search APIs", async () => {
  const originalFetch = globalThis.fetch;
  const originalApiUrl = process.env.FZBYPASS_API_URL;
  const originalApiKey = process.env.FZBYPASS_API_KEY;
  process.env.FZBYPASS_API_URL = "https://fz-search.test";
  process.env.FZBYPASS_API_KEY = "test-key";

  const requests: string[] = [];
  let includeInlineHit = true;
  globalThis.fetch = async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    requests.push(url.hostname);

    if (url.hostname === "vegamoviez.im") {
      return Response.json({
        hits: includeInlineHit
          ? [{ document: { permalink: "https://vegamoviez.im/hridayam-2022", post_title: "Hridayam (2022)" } }]
          : [],
      });
    }
    if (url.hostname === "hblinks.lol") return Response.json([]);
    if (url.hostname === "webfind.filmyflydla.space") return Response.json({ results: [] });
    if (url.pathname === "/bypass-title") {
      return Response.json({
        ok: true,
        results: [{
          site: "api-site",
          page_url: "https://hubcloud.test/movie",
          title: "No local result",
          clean_title: "no local result",
          year: "2022",
          ok: false,
          links: [],
        }],
      });
    }
    if (url.pathname === "/search") return Response.json({ ok: true, hits: [] });
    if (url.hostname === "ddl.dudux.lol") return Response.json({ items: [] });
    throw new Error(`Unexpected request: ${url.href}`);
  };

  try {
    const { searchInlineFirst } = await import("./sourceSearch");

    const inlineResult = await searchInlineFirst("Hridayam", "2022");
    assert.equal(inlineResult.source, "api");
    assert.equal(inlineResult.pages[0]?.page_url, "https://vegamoviez.im/hridayam-2022");
    assert.equal(inlineResult.pages[1]?.site, "api-site");
    const firstApiRequest = requests.indexOf("fz-search.test");
    assert.ok(firstApiRequest > requests.lastIndexOf("webfind.filmyflydla.space"));

    requests.length = 0;
    includeInlineHit = false;
    const apiResult = await searchInlineFirst("No local result", "2022");
    assert.equal(apiResult.source, "api");
    assert.equal(apiResult.pages[0]?.site, "api-site");
    const fallbackApiRequest = requests.indexOf("fz-search.test");
    assert.ok(fallbackApiRequest > requests.lastIndexOf("webfind.filmyflydla.space"));
  } finally {
    globalThis.fetch = originalFetch;
    if (originalApiUrl === undefined) delete process.env.FZBYPASS_API_URL;
    else process.env.FZBYPASS_API_URL = originalApiUrl;
    if (originalApiKey === undefined) delete process.env.FZBYPASS_API_KEY;
    else process.env.FZBYPASS_API_KEY = originalApiKey;
  }
});
