const URL_PATTERN = /\bhttps?:\/\/[^\s<>"']+/giu;
const MAX_URLS_PER_MESSAGE = 5;
const TELEGRAM_HOSTS = new Set(["t.me", "telegram.me", "telegram.dog"]);

function trimUrlCandidate(value) {
  let url = String(value || "").trim();
  url = url.replace(/[.,!?;:]+$/, "");
  for (const [closing, opening] of [[")", "("], ["]", "["], ["}", "{"]]) {
    while (
      url.endsWith(closing) &&
      url.split(closing).length > url.split(opening).length
    ) {
      url = url.slice(0, -1);
    }
  }
  return url;
}

function normalizePublicWebUrl(value) {
  const raw = trimUrlCandidate(value);
  if (!raw || raw.length > 4096) return null;

  try {
    const url = new URL(raw);
    if (
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      url.username ||
      url.password ||
      TELEGRAM_HOSTS.has(url.hostname.toLowerCase())
    ) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

export function extractMessageUrls(message, limit = MAX_URLS_PER_MESSAGE) {
  const text = String(message?.message ?? message?.text ?? "");
  const candidates = [];

  for (const entity of message?.entities ?? []) {
    if (entity.className === "MessageEntityTextUrl" && entity.url) {
      candidates.push({ offset: Number(entity.offset) || 0, url: entity.url });
    } else if (
      entity.className === "MessageEntityUrl" &&
      Number.isInteger(entity.offset) &&
      Number.isInteger(entity.length)
    ) {
      candidates.push({
        offset: entity.offset,
        url: text.slice(entity.offset, entity.offset + entity.length),
      });
    }
  }

  for (const match of text.matchAll(URL_PATTERN)) {
    candidates.push({ offset: match.index ?? 0, url: match[0] });
  }

  candidates.sort((left, right) => left.offset - right.offset);
  const urls = [];
  const seen = new Set();
  for (const candidate of candidates) {
    const url = normalizePublicWebUrl(candidate.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    urls.push(url);
    if (urls.length >= limit) break;
  }
  return urls;
}

export async function ingestChannelLink(
  url,
  { apiBaseUrl, botIngestKey, fetchImpl = fetch } = {},
) {
  if (!botIngestKey) throw new Error("BOT_INGEST_KEY is required to ingest channel links.");
  if (!apiBaseUrl) throw new Error("API_BASE_URL is required to ingest channel links.");

  const response = await fetchImpl(`${apiBaseUrl.replace(/\/+$/, "")}/bot/ingest`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Bot-Key": botIngestKey,
    },
    body: JSON.stringify({ url }),
    signal: AbortSignal.timeout(90_000),
  });

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(`Channel-link ingest returned non-JSON response (HTTP ${response.status}).`);
  }

  if (response.status === 400 || response.status === 422) {
    return { skipped: true, reason: result.error || `HTTP ${response.status}` };
  }
  if (!response.ok) {
    throw new Error(result.error || `Channel-link ingest failed (HTTP ${response.status}).`);
  }

  return {
    skipped: false,
    title: result.media?.title || "Unknown title",
    bypassService: result.bypass?.service || "unknown",
  };
}
