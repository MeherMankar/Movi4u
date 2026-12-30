import test from "node:test";
import assert from "node:assert/strict";

process.env.FZBYPASS_API_URL = "https://fzbot.example/api";
process.env.FZBYPASS_API_KEY = "fz-test-key";
const { buildFzSearchVariants } = await import("./fzbypassClient");

test("builds spaced title variants for concatenated search terms", () => {
  const variants = buildFzSearchVariants("herapheri");
  assert.ok(variants.includes("herapheri"));
  assert.ok(variants.includes("hera pheri"));
});

test("normalizes punctuation and whitespace without losing the exact query", () => {
  const variants = buildFzSearchVariants("  Spider-Man___No Way Home  ");
  assert.equal(variants[0], "spider man no way home");
  assert.ok(variants.every((variant) => variant.trim().length > 0));
  assert.ok(!variants.some((variant) => variant.includes("_")));
});

test("adds Ramayan and Ramayana spelling variants", () => {
  assert.ok(buildFzSearchVariants("Ramayana").includes("ramayan"));
  assert.ok(buildFzSearchVariants("Ramayan").includes("ramayana"));
});
