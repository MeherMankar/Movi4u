import http from "node:http";
import { performance } from "node:perf_hooks";

const size = 1024 * 1024;
const server = http.createServer((req, res) => {
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Content-Type", "video/mp4");
  if (req.method === "HEAD") {
    res.setHeader("Content-Length", size);
    res.end();
    return;
  }
  res.statusCode = 206;
  res.setHeader("Content-Range", `bytes 0-65535/${size}`);
  res.setHeader("Content-Length", 65536);
  res.end(Buffer.alloc(65536, 1));
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}/`;
const measurements = [];

for (let index = 0; index < 20; index++) {
  const start = performance.now();
  const response = await fetch(base, { method: "HEAD" });
  await response.arrayBuffer();
  const headMs = performance.now() - start;

  const streamStart = performance.now();
  const streamResponse = await fetch(base, { headers: { Range: "bytes=0-65535" } });
  const reader = streamResponse.body?.getReader();
  if (reader) await reader.read();
  if (reader) await reader.cancel();
  const ttfbMs = performance.now() - streamStart;
  measurements.push({ headMs, ttfbMs });
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
function p95(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
}

console.log(`head_median_ms=${median(measurements.map((item) => item.headMs)).toFixed(2)}|head_p95_ms=${p95(measurements.map((item) => item.headMs)).toFixed(2)}`);
console.log(`synthetic_ttfb_median_ms=${median(measurements.map((item) => item.ttfbMs)).toFixed(2)}|synthetic_ttfb_p95_ms=${p95(measurements.map((item) => item.ttfbMs)).toFixed(2)}|samples=20`);

await new Promise((resolve) => server.close(resolve));
