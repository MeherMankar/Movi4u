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

test("container startup runs all services without a role variable", async () => {
  const start = await readFile(new URL("../start.sh", import.meta.url), "utf8");
  const supervisor = await readFile(new URL("../scripts/startServices.mjs", import.meta.url), "utf8");
  assert.match(start, /exec node scripts\/startServices\.mjs/);
  for (const service of ["artifacts/api-server/dist/index.mjs", "artifacts/tg-bot/src/bot.mjs", "artifacts/tg-bot/src/indexer.mjs"]) {
    assert.ok(supervisor.includes(service));
  }
  assert.doesNotMatch(`${start}\n${supervisor}`, /MOVI4U_SERVICE_ROLE|RUN_API|RUN_BOT|RUN_INDEXER/);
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

test("Render manifest runs the complete app in one web service", async () => {
  const render = await readFile(new URL("../render.yaml", import.meta.url), "utf8");
  assert.equal((render.match(/^\s+- type: web$/gm) || []).length, 1);
  assert.doesNotMatch(render, /type: worker|MOVI4U_SERVICE_ROLE/);
  assert.match(render, /envVarGroups:[\s\S]*name: movi4u-database[\s\S]*key: MONGO_URI[\s\S]*name: movi4u-media[\s\S]*key: BYPASS_API_KEY/);
  assert.match(render, /fromGroup: movi4u-database/);
  assert.match(render, /fromGroup: movi4u-media/);
  assert.match(render, /key: AUTH_SESSION_SECRET\s+generateValue: true/);
  assert.match(render, /key: MEDIA_STREAM_SECRET\s+generateValue: true/);
  assert.match(render, /key: CALLBACK_SIGNING_SECRET\s+generateValue: true/);
  assert.match(render, /key: BOT_INGEST_KEY\s+generateValue: true/);
  assert.match(render, /key: TELEGRAM_BOT_TOKEN/);
  assert.match(render, /key: TELEGRAM_API_ID/);
  assert.match(render, /key: TELEGRAM_API_HASH/);
  assert.doesNotMatch(render, /key: TELEGRAM_USERBOT_SESSION/);
  assert.doesNotMatch(render, /BYPASS_API_URL|BYPASS_TIMEOUT_MS|MOVI4U_SERVICE_ROLE/);
});

test("Heroku manifest builds and runs the Docker web process", async () => {
  const heroku = await readFile(new URL("../heroku.yml", import.meta.url), "utf8");
  assert.match(heroku, /^build:\s+docker:\s+web: Dockerfile/m);
  assert.match(heroku, /^run:\s+web: \.\/start\.sh/m);
});
