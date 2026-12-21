export interface TelegramBotFileInfo {
  filePath: string;
  fileSize: number;
}

export class TelegramBotApiError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = "TelegramBotApiError";
  }
}

function getBotApiBaseUrl(baseUrl = process.env.TELEGRAM_BOT_API_BASE_URL || "https://api.telegram.org"): URL {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new TelegramBotApiError("Telegram Bot API base URL is invalid.", 503);
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new TelegramBotApiError("Telegram Bot API base URL is invalid.", 503);
  }
  return url;
}

function botApiPath(baseUrl: URL, path: string): URL {
  return new URL(path, baseUrl);
}

function botFileUrl(baseUrl: URL, token: string, filePath: string): URL {
  let segments: string[];
  try {
    segments = filePath.replace(/^\/+/, "").split("/").map(decodeURIComponent);
  } catch {
    throw new TelegramBotApiError("Telegram returned an invalid file path.", 502);
  }
  if (
    !segments.length ||
    segments.some((segment) =>
      !segment ||
      segment === "." ||
      segment === ".." ||
      /[\\/\u0000-\u001f]/.test(segment)
    )
  ) {
    throw new TelegramBotApiError("Telegram returned an invalid file path.", 502);
  }
  return botApiPath(baseUrl, `/file/bot${token}/${segments.map(encodeURIComponent).join("/")}`);
}

export async function getTelegramBotFileInfo(
  fileId: string,
  {
    token = process.env.TELEGRAM_BOT_TOKEN || "",
    baseUrl = process.env.TELEGRAM_BOT_API_BASE_URL,
    fetchImpl = fetch,
    knownFileSize,
  }: {
    token?: string;
    baseUrl?: string;
    fetchImpl?: typeof fetch;
    knownFileSize?: number;
  } = {},
): Promise<TelegramBotFileInfo> {
  if (!token) throw new TelegramBotApiError("Telegram Bot API token is not configured.", 503);
  if (!fileId.trim()) throw new TelegramBotApiError("Telegram file ID is missing.", 404);
  const apiBase = getBotApiBaseUrl(baseUrl);
  let response: Response;
  try {
    response = await fetchImpl(botApiPath(apiBase, `/bot${token}/getFile`), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ file_id: fileId }),
      signal: AbortSignal.timeout(10000),
      redirect: "error",
    });
  } catch {
    throw new TelegramBotApiError("Telegram Bot API could not be reached.", 502);
  }

  let payload: {
    ok?: boolean;
    description?: string;
    result?: { file_path?: string; file_size?: number };
  };
  try {
    payload = await response.json() as typeof payload;
  } catch {
    throw new TelegramBotApiError("Telegram Bot API returned an invalid response.", 502);
  }
  if (!response.ok || payload.ok !== true) {
    const description = String(payload.description || "").toLowerCase();
    if (/file is too big|file size.*limit|too large/.test(description)) {
      throw new TelegramBotApiError(
        "Telegram's hosted Bot API cannot download this file size; configure a local Bot API server.",
        413,
      );
    }
    throw new TelegramBotApiError("Telegram Bot API could not resolve this file.", 502);
  }
  const filePath = payload.result?.file_path;
  const reportedSize = Number(payload.result?.file_size);
  const fallbackSize = Number(knownFileSize);
  const fileSize = Number.isSafeInteger(reportedSize) && reportedSize > 0
    ? reportedSize
    : fallbackSize;
  if (
    typeof filePath !== "string" ||
    !Number.isSafeInteger(fileSize) ||
    fileSize <= 0
  ) {
    throw new TelegramBotApiError("Telegram Bot API returned incomplete file information.", 502);
  }
  return { filePath, fileSize };
}

export async function openTelegramBotFile(
  fileId: string,
  {
    range,
    signal,
    token = process.env.TELEGRAM_BOT_TOKEN || "",
    baseUrl = process.env.TELEGRAM_BOT_API_BASE_URL,
    fetchImpl = fetch,
  }: {
    range?: string;
    signal?: AbortSignal;
    token?: string;
    baseUrl?: string;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<{ info: TelegramBotFileInfo; response: Response }> {
  const info = await getTelegramBotFileInfo(fileId, { token, baseUrl, fetchImpl });
  const response = await downloadTelegramBotFile(info, { range, signal, token, baseUrl, fetchImpl });
  return { info, response };
}

export async function downloadTelegramBotFile(
  info: TelegramBotFileInfo,
  {
    range,
    signal,
    token = process.env.TELEGRAM_BOT_TOKEN || "",
    baseUrl = process.env.TELEGRAM_BOT_API_BASE_URL,
    fetchImpl = fetch,
  }: {
    range?: string;
    signal?: AbortSignal;
    token?: string;
    baseUrl?: string;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<Response> {
  if (!token) throw new TelegramBotApiError("Telegram Bot API token is not configured.", 503);
  const apiBase = getBotApiBaseUrl(baseUrl);
  const headers = range ? { Range: range } : undefined;
  let response: Response;
  try {
    response = await fetchImpl(botFileUrl(apiBase, token, info.filePath), {
      headers,
      signal,
      redirect: "error",
    });
  } catch {
    throw new TelegramBotApiError("Telegram file download could not be started.", 502);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new TelegramBotApiError("Telegram file download failed.", 502);
  }
  return response;
}
