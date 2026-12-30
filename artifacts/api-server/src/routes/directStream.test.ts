import test from "node:test";
import assert from "node:assert/strict";
import { normalizeMimeType } from "../lib/sourceMimeType";
import { fetchSourceProbe, streamContentDisposition } from "./directStream";

test("stream MIME types identify video when providers report generic or nonstandard types", () => {
  assert.equal(normalizeMimeType("application/octet-stream", "mkv", "Test.mkv"), "video/x-matroska");
  assert.equal(normalizeMimeType("video/mkv", "mkv", "Test.mkv"), "video/x-matroska");
  assert.equal(normalizeMimeType("application/octet-stream", "mp4", "Test.mp4"), "video/mp4");
});

test("stream responses advertise the original video filename and extension", () => {
  const source = {
    label: "2160p",
    originalFilename: "Test.Video.2160p.mkv",
    container: "mkv",
  };
  assert.equal(
    streamContentDisposition("source-1", "video/mkv", source, false),
    "inline; filename=\"Test.Video.2160p.mkv\"; filename*=UTF-8''Test.Video.2160p.mkv",
  );
  assert.equal(
    streamContentDisposition("source-1", "video/mkv", source, true),
    "attachment; filename=\"Test.Video.2160p.mkv\"; filename*=UTF-8''Test.Video.2160p.mkv",
  );
});

test("falls back to a ranged GET when a provider HEAD probe stalls", async () => {
  const methods: string[] = [];
  const ranges: Array<string | null> = [];
  const fetcher: typeof fetch = async (_input, init) => {
    const method = String(init?.method);
    methods.push(method);
    ranges.push(new Headers(init?.headers).get("range"));
    if (method === "HEAD") {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      });
    }
    return new Response(new Uint8Array([0]), {
      status: 206,
      headers: {
        "content-range": "bytes 0-0/100",
        "content-type": "video/mp4",
      },
    });
  };

  const response = await fetchSourceProbe(
    "https://media.example/video.mp4",
    AbortSignal.timeout(1_000),
    fetcher,
    10,
  );

  assert.equal(response.status, 206);
  assert.deepEqual(methods, ["HEAD", "GET"]);
  assert.deepEqual(ranges, [null, "bytes=0-0"]);
});

test("retries an expired HEAD probe with a ranged GET before treating the source as expired", async () => {
  const methods: string[] = [];
  const fetcher: typeof fetch = async (_input, init) => {
    const method = String(init?.method);
    methods.push(method);
    if (method === "HEAD") return new Response(null, { status: 410 });
    return new Response(new Uint8Array([0]), {
      status: 206,
      headers: {
        "content-range": "bytes 0-0/100",
        "content-type": "video/mp4",
      },
    });
  };

  const response = await fetchSourceProbe(
    "https://media.example/video.mp4",
    AbortSignal.timeout(1_000),
    fetcher,
  );

  assert.equal(response.status, 206);
  assert.deepEqual(methods, ["HEAD", "GET"]);
});

test("does not retry the range probe after the overall startup deadline", async () => {
  const controller = new AbortController();
  const methods: string[] = [];
  const fetcher: typeof fetch = async (_input, init) => {
    methods.push(String(init?.method));
    if (String(init?.method) === "HEAD") {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      });
    }
    return new Response(null, { status: 206 });
  };

  const request = fetchSourceProbe(
    "https://media.example/video.mp4",
    controller.signal,
    fetcher,
    10,
  );
  setTimeout(() => controller.abort(new Error("overall deadline")), 1);
  await assert.rejects(request, /overall deadline/);
  assert.deepEqual(methods, ["HEAD"]);
});
