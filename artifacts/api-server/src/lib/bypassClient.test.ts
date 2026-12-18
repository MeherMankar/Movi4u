import test from "node:test";
import assert from "node:assert/strict";

const previousBypassKey = process.env.BYPASS_API_KEY;
process.env.BYPASS_API_KEY = "test-key";
const { bypassUrl } = await import("./bypassClient");
if (previousBypassKey === undefined) delete process.env.BYPASS_API_KEY;
else process.env.BYPASS_API_KEY = previousBypassKey;

test("normalizes bypass file name, size, per-link quality and size", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({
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
  }), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;

  try {
    const result = await bypassUrl("https://gdflix.dev/file/example");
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
