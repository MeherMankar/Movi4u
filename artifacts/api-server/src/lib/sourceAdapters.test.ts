import test from "node:test";
import assert from "node:assert/strict";
import { DirectMediaAdapter, TelegramMediaAdapter } from "./sourceAdapters";

test("direct adapter accepts only recognized HTTP(S) URLs", () => {
  const adapter = new DirectMediaAdapter();
  assert.equal(adapter.canResolve("https://example.com/movie.mp4"), true);
  assert.equal(adapter.canResolve("file:///tmp/movie.mp4"), false);
  assert.equal(adapter.canResolve("javascript:alert(1)"), false);
});

test("direct adapter rejects embedded URL credentials", () => {
  const adapter = new DirectMediaAdapter();
  assert.equal(adapter.canResolve("https://user:pass@example.com/movie.mp4"), false);
});

test("telegram adapter requires an explicit Telegram reference", () => {
  const adapter = new TelegramMediaAdapter();
  assert.equal(adapter.canResolve("telegram:channel:-100123:42"), true);
  assert.equal(adapter.canResolve("https://t.me/c/123/42"), false);
});
