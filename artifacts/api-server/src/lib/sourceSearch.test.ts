import test from "node:test";
import assert from "node:assert/strict";

test("searches built-ins first and uses the FZBypassBot /search contract", async () => {
  const originalFetch = globalThis.fetch;
  const originalApiUrl = process.env.FZBYPASS_API_URL;
  const originalApiKey = process.env.FZBYPASS_API_KEY;
  process.env.FZBYPASS_API_URL = "https://fz-search.test";
  process.env.FZBYPASS_API_KEY = "test-key";

  const requests: Array<{ hostname: string; pathname: string; body: Record<string, unknown> | null }> = [];
  const lastInlineRequestIndex = () => requests.reduce(
    (last, request, index) => request.hostname !== "fz-search.test" ? index : last,
    -1,
  );
  let includeInlineHit = true;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const body = typeof init?.body === "string"
      ? JSON.parse(init.body) as Record<string, unknown>
      : null;
    requests.push({ hostname: url.hostname, pathname: url.pathname, body });

    if (url.hostname === "vegamoviez.im" && url.pathname === "/ts-search.php") {
      return Response.json({
        hits: includeInlineHit
          ? [{ document: { permalink: "https://vegamoviez.im/hridayam-2022", post_title: "Hridayam (2022)" } }]
          : [],
      });
    }
    if (url.hostname === "vegamoviez.im") return new Response("", { status: 404 });
    if (url.hostname === "hblinks.lol") return Response.json([]);
    if (url.hostname === "webfind.filmyflydla.space") return Response.json({ results: [] });
    if (url.hostname === "fz-search.test" && url.pathname === "/search") {
      const requestTitle = String(body?.title ?? "");
      const requestYear = String(body?.year ?? "");
      return Response.json({
        ok: true,
        hits: [{
          url: `https://api-search.test/${requestTitle.toLowerCase().replace(/\s+/g, "-")}`,
          title: `${requestTitle} (${requestYear})`,
          clean_title: requestTitle.toLowerCase(),
          site: "api-site",
          year: requestYear,
        }],
      });
    }
    return new Response("", { status: 404 });
  };

  try {
    const { searchInlineFirst } = await import("./sourceSearch");

    const inlineResult = await searchInlineFirst("Hridayam 2022");
    assert.equal(inlineResult.source, "api");
    assert.equal(inlineResult.pages[0]?.page_url, "https://vegamoviez.im/hridayam-2022");
    assert.equal(inlineResult.pages[1]?.site, "api-site");
    const firstApiRequest = requests.findIndex((request) => request.hostname === "fz-search.test");
    assert.ok(firstApiRequest > lastInlineRequestIndex());
    assert.equal(requests[firstApiRequest]?.pathname, "/search");
    assert.deepEqual(requests[firstApiRequest]?.body, { title: "Hridayam", year: "2022", max_hits: 10 });

    requests.length = 0;
    includeInlineHit = false;
    const apiResult = await searchInlineFirst("No local result 2022");
    assert.equal(apiResult.source, "api");
    assert.equal(apiResult.pages[0]?.site, "api-site");
    const fallbackApiRequest = requests.findIndex((request) => request.hostname === "fz-search.test");
    assert.ok(fallbackApiRequest > lastInlineRequestIndex());
    assert.equal(requests[fallbackApiRequest]?.pathname, "/search");
    assert.deepEqual(requests[fallbackApiRequest]?.body, {
      title: "No local result",
      year: "2022",
      max_hits: 10,
    });
    assert.equal(requests.some((request) =>
      request.pathname === "/bypass-title" || request.pathname === "/search-and-bypass"), false);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalApiUrl === undefined) delete process.env.FZBYPASS_API_URL;
    else process.env.FZBYPASS_API_URL = originalApiUrl;
    if (originalApiKey === undefined) delete process.env.FZBYPASS_API_KEY;
    else process.env.FZBYPASS_API_KEY = originalApiKey;
  }
});
