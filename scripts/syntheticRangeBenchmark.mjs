import http from "node:http";
import { performance } from "node:perf_hooks";

const size = 2 * 1024 * 1024;

function parseRange(header) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header || "");
  if (!match) return null;
  const startText = match[1];
  const endText = match[2];
  if (startText === "") {
    const suffix = Number(endText);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null;
    const start = Math.max(0, size - suffix);
    return { start, end: size - 1 };
  }
  const start = Number(startText);
  const end = endText === "" ? size - 1 : Number(endText);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) return null;
  return { start, end: Math.min(end, size - 1) };
}

const server = http.createServer((req, res) => {
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Content-Type", "video/mp4");
  if (req.method === "HEAD") {
    res.setHeader("Content-Length", size);
    res.statusCode = 200;
    res.end();
    return;
  }
  if (!req.headers.range) {
    res.statusCode = 200;
    res.setHeader("Content-Length", size);
    res.end(Buffer.alloc(size, 1));
    return;
  }
  const range = parseRange(req.headers.range);
  if (!range) {
    res.statusCode = 416;
    res.setHeader("Content-Range", `bytes */${size}`);
    res.end();
    return;
  }
  const length = range.end - range.start + 1;
  res.statusCode = 206;
  res.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
  res.setHeader("Content-Length", length);
  res.end(Buffer.alloc(length, 1));
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}/`;

async function probe(label, init) {
  const start = performance.now();
  const response = await fetch(base, init);
  await response.arrayBuffer();
  const elapsed = performance.now() - start;
  console.log(`${label}|status=${response.status}|bytes=${response.headers.get("content-length") || "-"}|ms=${elapsed.toFixed(2)}|range=${response.headers.get("content-range") || "-"}|accept=${response.headers.get("accept-ranges") || "-"}`);
}

await probe("HEAD", { method: "HEAD" });
await probe("GET", {});
await probe("normal-range", { headers: { Range: "bytes=1000-1999" } });
await probe("open-range", { headers: { Range: "bytes=1000-" } });
await probe("suffix-range", { headers: { Range: "bytes=-1000" } });
await probe("invalid-range", { headers: { Range: "bytes=3000000-" } });

for (const concurrency of [1, 5, 10]) {
  const start = performance.now();
  const statuses = await Promise.all(Array.from({ length: concurrency }, async () => {
    const response = await fetch(base, { headers: { Range: "bytes=0-65535" } });
    await response.arrayBuffer();
    return response.status;
  }));
  const elapsed = performance.now() - start;
  console.log(`concurrency=${concurrency}|statuses=${statuses.join(",")}|elapsed=${elapsed.toFixed(2)}ms|rss=${Math.round(process.memoryUsage().rss / 1024 / 1024)}MB`);
}

const controller = new AbortController();
const cancelledStart = performance.now();
const cancelled = await fetch(base, { headers: { Range: "bytes=0-" }, signal: controller.signal }).then((response) => {
  controller.abort();
  return "cancelled";
}).catch(() => "cancelled");
console.log(`client_disconnect|result=${cancelled}|elapsed=${(performance.now() - cancelledStart).toFixed(2)}ms`);

await new Promise((resolve) => server.close(resolve));
