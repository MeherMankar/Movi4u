import test from "node:test";
import assert from "node:assert/strict";
import type { BypassResponse } from "./bypassClient";
import { refreshSourcesForProvider } from "./bulkSourceRefresh";

function available(url: string) {
  return {
    status: "available" as const,
    source: {
      provider: "direct",
      playbackType: "direct" as const,
      resolvedUrl: url,
      supportsRange: true,
      mimeType: "video/mp4",
      metadata: {},
    },
  };
}

test("refreshes all provider sources by quality while retaining each original URL", async () => {
  const updates: Array<{ id: string; changes: Record<string, unknown> }> = [];
  const bypassCalls: string[] = [];
  const responses = new Map<string, BypassResponse>([
    ["https://vcloud.example/movie", {
      success: true,
      service: "vcloud",
      links: [
        { url: "https://cdn.example/movie-720.mp4", quality: "720p" },
        { url: "https://cdn.example/movie-1080.mp4", quality: "1080p" },
      ],
      executionTime: "",
    }],
  ]);
  const result = await refreshSourcesForProvider([
    {
      id: "source-720",
      sourceReference: "https://old-cdn.example/movie-720.mp4",
      originUrl: "https://vcloud.example/movie",
      quality: "720p",
    },
    {
      id: "source-1080",
      sourceReference: "https://old-cdn.example/movie-1080.mp4",
      originUrl: "https://vcloud.example/movie",
      quality: "1080p",
    },
  ], "vcloud", {
    ensurePublic: async (url) => new URL(url),
    bypass: async (url) => {
      bypassCalls.push(url);
      const response = responses.get(url);
      if (!response) throw new Error("Missing mock response.");
      return response;
    },
    resolveDirect: async (url) => available(url),
    updateSource: async (id, changes) => {
      updates.push({ id, changes });
      return true;
    },
  });

  assert.equal(result.matched, 2);
  assert.equal(result.updated, 2);
  assert.deepEqual(result.failed, []);
  assert.deepEqual(bypassCalls, ["https://vcloud.example/movie"]);
  assert.deepEqual(updates.map(({ id, changes }) => [id, changes.sourceReference]), [
    ["source-720", "https://cdn.example/movie-720.mp4"],
    ["source-1080", "https://cdn.example/movie-1080.mp4"],
  ]);
  assert.ok(updates.every(({ changes }) => changes.originUrl === "https://vcloud.example/movie"));
});

test("does not overwrite a source when the refreshed DDL conflicts", async () => {
  const result = await refreshSourcesForProvider([
    {
      id: "source-1",
      sourceReference: "https://old-cdn.example/video.mp4",
      originUrl: "https://filebee.example/video",
    },
  ], "filebee", {
    ensurePublic: async (url) => new URL(url),
    bypass: async () => ({
      success: true,
      service: "filebee",
      links: [{ url: "https://cdn.example/video.mp4" }],
      executionTime: "",
    }),
    resolveDirect: async (url) => available(url),
    updateSource: async (_id, changes) => {
      if ("sourceReference" in changes) {
        const error = Object.assign(new Error("duplicate source reference"), { code: 11000 });
        throw error;
      }
      assert.equal(changes.originUrl, "https://filebee.example/video");
      return true;
    },
  });

  assert.equal(result.updated, 0);
  assert.equal(result.failed.length, 1);
  assert.match(result.failed[0].reason, /already assigned/);
});

test("stops provider-wide refresh after an upstream 502 and counts unattempted sources", async () => {
  const bypassCalls: string[] = [];
  const result = await refreshSourcesForProvider([
    { id: "source-1", sourceReference: "https://vcloud.example/one" },
    { id: "source-2", sourceReference: "https://vcloud.example/two" },
    { id: "source-3", sourceReference: "https://vcloud.example/three" },
  ], "vcloud", {
    ensurePublic: async (url) => new URL(url),
    bypass: async (url) => {
      bypassCalls.push(url);
      throw new Error("Bypass API returned non-JSON response (HTTP 502).");
    },
    resolveDirect: async (url) => available(url),
    updateSource: async () => { throw new Error("No source should be updated."); },
  });

  assert.equal(result.matched, 3);
  assert.equal(result.failed.length, 1);
  assert.equal(result.deferred, 2);
  assert.match(result.stoppedReason || "", /HTTP 502/);
  assert.equal(bypassCalls.length, 1);
});
