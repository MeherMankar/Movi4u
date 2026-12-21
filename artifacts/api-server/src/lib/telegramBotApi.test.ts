import assert from "node:assert/strict";
import test from "node:test";
import { getTelegramBotFileInfo, openTelegramBotFile, TelegramBotApiError } from "./telegramBotApi";

test("Telegram Bot API resolves file metadata and opens the file with a byte range", async () => {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = (async (input, init) => {
    requests.push({ url: String(input), init });
    if (requests.length === 1) {
      return Response.json({ ok: true, result: { file_path: "videos/movie.mp4", file_size: 100 } });
    }
    return new Response("bytes", { status: 206 });
  }) as typeof fetch;

  const opened = await openTelegramBotFile("file-id", {
    token: "test-token",
    baseUrl: "https://telegram.example",
    range: "bytes=10-14",
    fetchImpl,
  });

  assert.equal(opened.info.fileSize, 100);
  assert.equal(requests[0].url, "https://telegram.example/bottest-token/getFile");
  assert.equal(requests[1].url, "https://telegram.example/file/bottest-token/videos/movie.mp4");
  assert.equal(new Headers(requests[1].init?.headers).get("range"), "bytes=10-14");
  assert.equal(opened.response.status, 206);
});

test("Telegram Bot API reports hosted file-size limits with setup guidance", async () => {
  const fetchImpl = (async () => Response.json({
    ok: false,
    description: "File is too big",
  }, { status: 400 })) as typeof fetch;

  await assert.rejects(
    getTelegramBotFileInfo("file-id", {
      token: "test-token",
      baseUrl: "https://telegram.example",
      fetchImpl,
    }),
    (error: unknown) => error instanceof TelegramBotApiError && error.statusCode === 413,
  );
});

test("Telegram Bot API uses the indexed size when getFile omits file_size", async () => {
  const info = await getTelegramBotFileInfo("file-id", {
    token: "test-token",
    baseUrl: "https://telegram.example",
    knownFileSize: 2048,
    fetchImpl: (async () => Response.json({
      ok: true,
      result: { file_path: "/var/lib/telegram-bot-api/videos/movie.mp4" },
    })) as typeof fetch,
  });

  assert.equal(info.fileSize, 2048);
  assert.equal(info.filePath, "/var/lib/telegram-bot-api/videos/movie.mp4");
});

test("Telegram Bot API rejects unsafe file paths and malformed base URLs", async () => {
  const fetchImpl = (async () => Response.json({
    ok: true,
    result: { file_path: "../private", file_size: 100 },
  })) as typeof fetch;

  await assert.rejects(
    openTelegramBotFile("file-id", {
      token: "test-token",
      baseUrl: "https://telegram.example",
      fetchImpl,
    }),
    (error: unknown) => error instanceof TelegramBotApiError && error.statusCode === 502,
  );
  await assert.rejects(
    getTelegramBotFileInfo("file-id", {
      token: "test-token",
      baseUrl: "https://user:pass@telegram.example",
      fetchImpl,
    }),
    (error: unknown) => error instanceof TelegramBotApiError && error.statusCode === 503,
  );
});
