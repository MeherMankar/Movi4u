import test from "node:test";
import assert from "node:assert/strict";
import { isCorsOriginAllowed, parseCorsOrigins } from "./corsConfig";

test("credentialed CORS uses exact approved origins", () => {
  const origins = parseCorsOrigins("https://a.example, https://b.example/");
  assert.deepEqual(origins, ["https://a.example", "https://b.example"]);
  assert.equal(isCorsOriginAllowed("https://a.example", origins, false), true);
  assert.equal(isCorsOriginAllowed("https://evil.example", origins, false), false);
  assert.equal(isCorsOriginAllowed(undefined, origins, false), false);
});

test("development with no configured origins preserves non-Origin and permissive behavior", () => {
  assert.equal(isCorsOriginAllowed(undefined, [], true), true);
  assert.equal(isCorsOriginAllowed("http://localhost:8080", [], true), true);
});
