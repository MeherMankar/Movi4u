import test from "node:test";
import assert from "node:assert/strict";
import {
  getPythonCommands,
  isImdbKitEnabled,
  searchImdbKitCandidates,
} from "../lib/imdb-kit-client/src/index.mjs";

test("keeps IMDbKit searches disabled when explicitly opted out", async () => {
  assert.equal(isImdbKitEnabled("false"), false);
  const candidates = await searchImdbKitCandidates("Interstaller", { enabled: false });
  assert.deepEqual(candidates, []);
});

test("enables IMDbKit when its environment setting is absent or not false", () => {
  assert.equal(isImdbKitEnabled(undefined), true);
  assert.equal(isImdbKitEnabled(""), true);
  assert.equal(isImdbKitEnabled("true"), true);
});

test("tries configured Python, environment Python, and common interpreter names in order", () => {
  assert.deepEqual(
    getPythonCommands({
      IMDBKIT_PYTHON_COMMAND: "/app/.heroku/python/bin/python",
      PYTHON: "/custom/python",
    }, "linux"),
    ["/app/.heroku/python/bin/python", "/custom/python", "python3", "python"],
  );
  assert.deepEqual(
    getPythonCommands({}, "win32"),
    ["python"],
  );
});
