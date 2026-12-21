import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { services, superviseServices } from "./startServices.mjs";

class FakeChild extends EventEmitter {
  exitCode = null;
  signalCode = null;
  signals = [];

  kill(signal) {
    this.signals.push(signal);
    setImmediate(() => {
      this.signalCode = signal;
      this.emit("exit", null, signal);
      this.emit("close", null, signal);
    });
    return true;
  }

  exitUnexpectedly(code) {
    this.exitCode = code;
    this.emit("exit", code, null);
    this.emit("close", code, null);
  }
}

function createRuntime() {
  const runtime = new EventEmitter();
  runtime.env = {};
  runtime.exitCode = undefined;
  return runtime;
}

test("the container defines API, bot, and optional userbot indexer", () => {
  assert.deepEqual(services.map(({ name }) => name), ["api", "bot", "indexer"]);
});

test("an unexpected child exit shuts down the remaining services", async () => {
  const children = [];
  const runtime = createRuntime();
  const completion = superviseServices({
    runtime,
    logger: { log() {}, error() {} },
    spawnProcess: () => {
      const child = new FakeChild();
      children.push(child);
      return child;
    },
  });

  children[1].exitUnexpectedly(1);

  assert.equal(await completion, 1);
  assert.equal(runtime.exitCode, 1);
  assert.deepEqual(children.map(({ signals }) => signals), [["SIGTERM"], []]);
});

test("container shutdown is propagated gracefully to all services", async () => {
  const children = [];
  const runtime = createRuntime();
  const completion = superviseServices({
    runtime,
    logger: { log() {}, error() {} },
    spawnProcess: () => {
      const child = new FakeChild();
      children.push(child);
      return child;
    },
  });

  runtime.emit("SIGTERM");

  assert.equal(await completion, 0);
  assert.equal(runtime.exitCode, 0);
  assert.deepEqual(children.map(({ signals }) => signals), [["SIGTERM"], ["SIGTERM"]]);
});

test("the userbot indexer is skipped unless explicitly enabled", async () => {
  const started = [];
  const runtime = createRuntime();
  const completion = superviseServices({
    runtime,
    logger: { log() {}, error() {} },
    spawnProcess: (_command, args) => {
      started.push(args.join(" "));
      const child = new FakeChild();
      if (started.length === 2) setTimeout(() => runtime.emit("SIGTERM"), 10);
      return child;
    },
  });

  await completion;
  assert.deepEqual(started, [
    "--enable-source-maps artifacts/api-server/dist/index.mjs",
    "artifacts/tg-bot/src/bot.mjs",
  ]);
});

test("Telegram API credentials for bot MTProto do not automatically start the userbot indexer", async () => {
  const started = [];
  const runtime = createRuntime();
  runtime.env = {
    TELEGRAM_API_ID: "12345",
    TELEGRAM_API_HASH: "test-api-hash",
    TELEGRAM_BOT_TOKEN: "test-bot-token",
  };
  const completion = superviseServices({
    runtime,
    logger: { log() {}, error() {} },
    spawnProcess: (_command, args) => {
      started.push(args.join(" "));
      const child = new FakeChild();
      if (started.length === 2) setTimeout(() => runtime.emit("SIGTERM"), 10);
      return child;
    },
  });

  await completion;
  assert.deepEqual(started, [
    "--enable-source-maps artifacts/api-server/dist/index.mjs",
    "artifacts/tg-bot/src/bot.mjs",
  ]);
});

test("missing Telegram API credentials disable only the optional userbot indexer", async () => {
  const started = [];
  const runtime = createRuntime();
  runtime.env = { ENABLE_TELEGRAM_INDEXER: "true" };
  const errors = [];
  const completion = superviseServices({
    runtime,
    logger: { log() {}, error: (message) => errors.push(message) },
    spawnProcess: (_command, args) => {
      started.push(args.join(" "));
      const child = new FakeChild();
      if (started.length === 2) setTimeout(() => runtime.emit("SIGTERM"), 10);
      return child;
    },
  });

  assert.equal(await completion, 0);
  assert.deepEqual(started, [
    "--enable-source-maps artifacts/api-server/dist/index.mjs",
    "artifacts/tg-bot/src/bot.mjs",
  ]);
  assert.match(errors[0], /optional indexer disabled.*TELEGRAM_API_ID and TELEGRAM_API_HASH/);
});

test("an indexer AUTH_KEY_DUPLICATED-style exit does not stop API and bot", async () => {
  const children = [];
  const runtime = createRuntime();
  runtime.env = {
    ENABLE_TELEGRAM_INDEXER: "true",
    TELEGRAM_API_ID: "12345",
    TELEGRAM_API_HASH: "test-api-hash",
  };
  const errors = [];
  const completion = superviseServices({
    runtime,
    logger: { log() {}, error: (message) => errors.push(message) },
    spawnProcess: () => {
      const child = new FakeChild();
      children.push(child);
      if (children.length === 3) {
        setImmediate(() => children[2].exitUnexpectedly(1));
        setTimeout(() => runtime.emit("SIGTERM"), 10);
      }
      return child;
    },
  });

  assert.equal(await completion, 0);
  assert.equal(runtime.exitCode, 0);
  assert.deepEqual(children.map(({ signals }) => signals), [["SIGTERM"], ["SIGTERM"], []]);
  assert.match(errors[0], /optional indexer exited unexpectedly \(exit code 1\); API and bot will continue running/);
});

test("MOVI4U_SERVICES limits the services started by a container", async () => {
  const started = [];
  const runtime = createRuntime();
  runtime.env = {
    MOVI4U_SERVICES: "api,indexer",
    TELEGRAM_API_ID: "12345",
    TELEGRAM_API_HASH: "test-api-hash",
    ENABLE_TELEGRAM_INDEXER: "true",
  };
  const completion = superviseServices({
    runtime,
    logger: { log() {}, error() {} },
    spawnProcess: (_command, args) => {
      started.push(args.join(" "));
      const child = new FakeChild();
      setTimeout(() => runtime.emit("SIGTERM"), 10);
      return child;
    },
  });

  await completion;
  assert.deepEqual(started.map((command) => command.includes("api-server") ? "api" : "indexer"), ["api", "indexer"]);
});
