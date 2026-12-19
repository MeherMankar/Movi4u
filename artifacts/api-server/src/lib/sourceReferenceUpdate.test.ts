import test from "node:test";
import assert from "node:assert/strict";
import { persistRefreshedSourceReference } from "./sourceReferenceUpdate";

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
