import test from "node:test";
import assert from "node:assert/strict";

process.env.REDIS_URL = "";
const { cacheKeyFor, getOrSetCachedJson, withBypassConcurrencyLimit } =
  await import("./redisCache");

test("reuses cached JSON values without invoking the loader again", async () => {
  const key = cacheKeyFor("test-cache", `value-${Date.now()}`);
  let loadCount = 0;
  const load = async () => {
    loadCount++;
    return { title: "Interstellar" };
  };

  assert.deepEqual(await getOrSetCachedJson(key, 60, load), {
    title: "Interstellar",
  });
  assert.deepEqual(await getOrSetCachedJson(key, 60, load), {
    title: "Interstellar",
  });
  assert.equal(loadCount, 1);
});

test("limits concurrent bypass work when Redis is not configured", async () => {
  process.env.BYPASS_MAX_CONCURRENT = "2";
  let active = 0;
  let maximumActive = 0;

  await Promise.all(
    Array.from({ length: 8 }, () =>
      withBypassConcurrencyLimit(async () => {
        active++;
        maximumActive = Math.max(maximumActive, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active--;
      }),
    ),
  );

  assert.equal(maximumActive, 2);
  delete process.env.BYPASS_MAX_CONCURRENT;
});
