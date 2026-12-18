import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadUserbotSession } from "./userbotSession.mjs";

test("configured session takes precedence over the saved login file", async () => {
  assert.equal(await loadUserbotSession("configured-session", "unused"), "configured-session");
});

test("loads and trims the session saved by the bot login flow", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "movi4u-session-"));
  const sessionFile = path.join(directory, "telegram-userbot.session");
  try {
    await writeFile(sessionFile, " saved-session \n", "utf8");
    assert.equal(await loadUserbotSession("", sessionFile), "saved-session");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("returns empty when no userbot session has been saved yet", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "movi4u-session-"));
  try {
    assert.equal(
      await loadUserbotSession("", path.join(directory, "missing-session")),
      "",
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
