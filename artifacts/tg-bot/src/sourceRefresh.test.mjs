import test from "node:test";
import assert from "node:assert/strict";
import { persistRenewedSourceLink } from "./sourceRefresh.mjs";

test("persists a new bypass URL while retaining the original provider URL", async () => {
  let update;
  const persisted = await persistRenewedSourceLink({
    source: { id: "source-1", originUrl: "https://gofile.io/d/original" },
    sourceReference: "https://cdn.example/new-video.mp4",
    originUrl: "https://gofile.io/d/retry",
    updateSource: async (id, changes) => {
      update = { id, changes };
      return { id };
    },
    isDuplicateKeyError: () => false,
  });

  assert.equal(persisted, true);
  assert.equal(update.id, "source-1");
  assert.equal(update.changes.sourceReference, "https://cdn.example/new-video.mp4");
  assert.equal(update.changes.originUrl, "https://gofile.io/d/original");
  assert.ok(update.changes.lastCheckedAt instanceof Date);
});

test("uses the current provider URL when a source has no retained origin", async () => {
  let update;
  await persistRenewedSourceLink({
    source: { id: "source-2" },
    sourceReference: "https://cdn.example/new-video.mp4",
    originUrl: "https://gofile.io/d/original",
    updateSource: async (_id, changes) => {
      update = changes;
      return { id: "source-2" };
    },
    isDuplicateKeyError: () => false,
  });

  assert.equal(update.originUrl, "https://gofile.io/d/original");
});

test("does not overwrite a URL already assigned to another source", async () => {
  const duplicateKeyError = Object.assign(new Error("duplicate key"), { code: 11000 });
  const persisted = await persistRenewedSourceLink({
    source: { id: "source-1" },
    sourceReference: "https://cdn.example/owned-by-another-source.mp4",
    originUrl: "https://gofile.io/d/original",
    updateSource: async () => { throw duplicateKeyError; },
    isDuplicateKeyError: (error) => error?.code === 11000,
  });

  assert.equal(persisted, false);
});

test("propagates non-duplicate persistence errors", async () => {
  const updateError = new Error("database unavailable");

  await assert.rejects(
    persistRenewedSourceLink({
      source: { id: "source-1" },
      sourceReference: "https://cdn.example/new-video.mp4",
      originUrl: "https://gofile.io/d/original",
      updateSource: async () => { throw updateError; },
      isDuplicateKeyError: () => false,
    }),
    updateError,
  );
});
