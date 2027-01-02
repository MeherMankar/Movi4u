import test from "node:test";
import assert from "node:assert/strict";
import {
  canRefreshSourceReference,
  isDefinitiveSourceFailureStatus,
  isTransientSourceFailureStatus,
  persistRefreshedSourceReference,
} from "./sourceReferenceUpdate";

test("classifies only definite not-found and authorization responses as source expiry", () => {
  for (const status of [401, 403, 404, 410]) {
    assert.equal(isDefinitiveSourceFailureStatus(status), true);
    assert.equal(isTransientSourceFailureStatus(status), false);
  }
  for (const status of [408, 429, 500, 502, 503, 504]) {
    assert.equal(isDefinitiveSourceFailureStatus(status), false);
    assert.equal(isTransientSourceFailureStatus(status), status === 429 || status >= 500);
  }
});

test("identifies sources with a retained origin as refreshable", () => {
  assert.equal(canRefreshSourceReference({
    sourceReference: "https://cdn.example/video.mp4",
    originUrl: "https://gofile.io/d/example",
  }), true);
  assert.equal(canRefreshSourceReference({
    sourceReference: "https://buzzheavier.com/example",
  }), true);
  assert.equal(canRefreshSourceReference({
    sourceReference: "https://cdn.example/video.mp4",
  }), false);
});

test("keeps a refreshed source URL ephemeral when another source owns it", async () => {
  const updates: Array<Record<string, unknown>> = [];
  const duplicateKeyError = Object.assign(new Error("duplicate key"), { code: 11000 });

  const persisted = await persistRefreshedSourceReference(
    "source-1",
    "https://cdn.example/video.mp4",
    { status: "available" },
    async (_sourceId, changes) => {
      updates.push(changes);
      if ("sourceReference" in changes) throw duplicateKeyError;
    },
  );

  assert.equal(persisted, false);
  assert.deepEqual(updates, [
    { sourceReference: "https://cdn.example/video.mp4", status: "available" },
    { status: "available" },
  ]);
});

test("propagates non-duplicate source update errors", async () => {
  const updateError = new Error("database unavailable");

  await assert.rejects(
    persistRefreshedSourceReference(
      "source-1",
      "https://cdn.example/video.mp4",
      { status: "available" },
      async () => {
        throw updateError;
      },
    ),
    updateError,
  );
});
