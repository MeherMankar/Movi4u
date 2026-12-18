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

test("the container always launches the API, bot, and indexer", () => {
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
  assert.deepEqual(children.map(({ signals }) => signals), [["SIGTERM"], [], ["SIGTERM"]]);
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
  assert.deepEqual(children.map(({ signals }) => signals), [["SIGTERM"], ["SIGTERM"], ["SIGTERM"]]);
});
