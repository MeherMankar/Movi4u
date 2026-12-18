import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("Dockerfile uses frozen lockfile installs", async () => {
  const dockerfile = await readFile(new URL("../Dockerfile", import.meta.url), "utf8");
  assert.doesNotMatch(dockerfile, /pnpm install --no-frozen-lockfile/);
  assert.ok((dockerfile.match(/pnpm install --frozen-lockfile/g) || []).length >= 2);
  assert.match(dockerfile, /USER node/);
  assert.match(dockerfile, /CMD \["\.\/start\.sh"\]/);
});

test("start.sh resolves exactly one canonical role and has shutdown timeout", async () => {
  const start = await readFile(new URL("../start.sh", import.meta.url), "utf8");
  assert.match(start, /MOVI4U_SERVICE_ROLE/);
  assert.match(start, /case "\$MOVI4U_SERVICE_ROLE"/);
  assert.match(start, /SHUTDOWN_TIMEOUT_SECONDS/);
  assert.doesNotMatch(start, /RUN_BOT:-\$\{ENABLE_TELEGRAM_BOT:-true\}/);
});

test("CI builds Docker without publishing", async () => {
  const ci = await readFile(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  assert.match(ci, /docker build/);
  assert.doesNotMatch(ci, /docker push|registry-login|docker login/);
});

test("CI pnpm version matches packageManager declaration", async () => {
  const ci = await readFile(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.match(ci, /version: 10\.34\.10/);
  assert.equal(pkg.packageManager, "pnpm@10.34.10");
});

test("Render manifest uses canonical roles and explicit environment", async () => {
  const render = await readFile(new URL("../render.yaml", import.meta.url), "utf8");
  assert.match(render, /name: movi4u-api[\s\S]*MOVI4U_SERVICE_ROLE[\s\S]*value: api/);
  assert.match(render, /name: movi4u-telegram-bot[\s\S]*MOVI4U_SERVICE_ROLE[\s\S]*value: bot/);
  assert.match(render, /name: movi4u-telegram-indexer[\s\S]*MOVI4U_SERVICE_ROLE[\s\S]*value: indexer/);
  assert.doesNotMatch(render, /RUN_API|RUN_BOT|RUN_INDEXER|ENABLE_TELEGRAM_BOT|ENABLE_TELEGRAM_INDEXER/);
  assert.doesNotMatch(render, /key: MONGO_DB_NAME[\s\S]*value: movi4u/);
});
