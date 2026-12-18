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
  const apiService = render.split("name: movi4u-api")[1].split("name: movi4u-telegram-bot")[0];
  const botService = render.split("name: movi4u-telegram-bot")[1].split("name: movi4u-telegram-indexer")[0];
  assert.match(render, /envVarGroups:[\s\S]*name: movi4u-database[\s\S]*key: MONGO_URI[\s\S]*name: movi4u-media[\s\S]*key: BYPASS_API_KEY/);
  assert.match(apiService, /fromGroup: movi4u-database/);
  assert.match(apiService, /fromGroup: movi4u-media/);
  assert.match(apiService, /key: AUTH_SESSION_SECRET\s+generateValue: true/);
  assert.match(apiService, /key: MEDIA_STREAM_SECRET\s+generateValue: true/);
  assert.match(apiService, /key: BOT_INGEST_KEY\s+generateValue: true/);
  assert.doesNotMatch(apiService, /key: API_BASE_URL/);
  assert.doesNotMatch(apiService, /key: PLAYER_URL/);
  assert.doesNotMatch(apiService, /key: PUBLIC_APP_URL/);
  assert.doesNotMatch(apiService, /key: MONGO_URI|key: MONGO_DB_NAME|key: BYPASS_API_KEY|key: TMDB_API_KEY/);
  assert.match(botService, /key: TELEGRAM_BOT_TOKEN/);
  assert.match(botService, /key: CALLBACK_SIGNING_SECRET\s+generateValue: true/);
  assert.match(botService, /key: PLAYER_URL/);
  assert.match(botService, /fromGroup: movi4u-database/);
  assert.match(botService, /fromGroup: movi4u-media/);
  assert.doesNotMatch(botService, /key: MONGO_URI|key: MONGO_DB_NAME|key: BYPASS_API_KEY|key: TMDB_API_KEY/);
  assert.doesNotMatch(render, /key: BYPASS_API_URL|key: BYPASS_TIMEOUT_MS/);
  assert.doesNotMatch(render, /RUN_API|RUN_BOT|RUN_INDEXER|ENABLE_TELEGRAM_BOT|ENABLE_TELEGRAM_INDEXER/);
  const indexerService = render.split("name: movi4u-telegram-indexer")[1];
  assert.match(indexerService, /fromGroup: movi4u-database/);
  assert.doesNotMatch(indexerService, /key: MONGO_URI|key: MONGO_DB_NAME/);
});
