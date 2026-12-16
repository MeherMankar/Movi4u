import test from "node:test";
import assert from "node:assert/strict";
import { parseByteRange } from "./httpRange";

test("parses valid byte ranges and clamps the end", () => {
  assert.deepEqual(parseByteRange("bytes=10-19", 100), { start: 10, end: 19 });
  assert.deepEqual(parseByteRange("bytes=90-", 100), { start: 90, end: 99 });
  assert.deepEqual(parseByteRange("bytes=50-999", 100), { start: 50, end: 99 });
  assert.deepEqual(parseByteRange("bytes=-25", 100), { start: 75, end: 99 });
});

test("rejects unsatisfiable, malformed, and multi-range requests", () => {
  assert.equal(parseByteRange("bytes=100-", 100), null);
  assert.equal(parseByteRange("bytes=20-10", 100), null);
  assert.equal(parseByteRange("bytes=0-1,4-5", 100), null);
  assert.equal(parseByteRange("items=0-1", 100), null);
  assert.equal(parseByteRange("bytes=-0", 100), null);
});
