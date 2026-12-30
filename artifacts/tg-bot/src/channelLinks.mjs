const URL_PATTERN = /\bhttps?:\/\/[^\s<>"']+/giu;
const TELEGRAM_HOSTS = new Set(["t.me", "telegram.me", "telegram.dog"]);
const DDL_PROVIDER_HOSTS = new Set([
  "appdrive", "drivefire", "drivehub", "hubcloud", "hubdrive", "katdrive",
  "gdflix", "gdtot", "gdshare", "gcloud", "filepress", "pressbee", "vifix",
  "dotflix", "dtflix", "eonmovies", "filesdl", "sharer", "toxcloud",
  "multiup", "multiup2", "goflix", "drivecloud", "filebee", "nexdrive",
  "uploadhub", "extralink", "howblogs",
]);

export function resolveBotIngestApiBaseUrl(env = process.env) {
  const internalApiBaseUrl = `http://127.0.0.1:${env.PORT || 8080}/api`;
  const baseUrl = env.BOT_INGEST_API_BASE_URL ||
    (env.DYNO ? internalApiBaseUrl : env.API_BASE_URL || internalApiBaseUrl);
  return baseUrl.replace(/\/+$/, "");
}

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

export function extractMessageUrls(message) {
  const text = String(message?.message ?? message?.text ?? message?.caption ?? "");
  const entities = message?.entities ?? message?.caption_entities ?? [];
  const candidates = [];

  for (const entity of entities) {
    const type = entity.className ?? entity.type;
    if ((type === "MessageEntityTextUrl" || type === "text_link") && entity.url) {
      candidates.push({ offset: Number(entity.offset) || 0, url: entity.url });
    } else if (
      (type === "MessageEntityUrl" || type === "url") &&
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
  }
  return urls;
}

export function extractDdlProviderUrls(message) {
  return extractMessageUrls(message).filter((rawUrl) => {
    try {
      const labels = new URL(rawUrl).hostname.toLowerCase().replace(/\.$/, "").split(".");
      return labels.length >= 2 && DDL_PROVIDER_HOSTS.has(labels[labels.length - 2]);
    } catch {
      return false;
    }
  });
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = nextIndex++;
      if (index >= items.length) return;
      results[index] = await mapper(items[index], index);
    }
  }));
  return results;
}

export async function ingestMessageLinks(message, options) {
  const titleHint = String(message?.message ?? message?.text ?? message?.caption ?? "")
    .slice(0, 1000);
  return mapWithConcurrency(extractDdlProviderUrls(message), 2, async (url) => {
    try {
      return { url, result: await ingestChannelLink(url, { ...options, titleHint }) };
    } catch (error) {
      return {
        url,
        error: error instanceof Error ? error.message : String(error || "Unknown error"),
      };
    }
  });
}

export async function ingestChannelLink(
  url,
  { apiBaseUrl, botIngestKey, titleHint, fetchImpl = fetch } = {},
) {
  if (!botIngestKey) throw new Error("BOT_INGEST_KEY is required to ingest channel links.");
  if (!apiBaseUrl) throw new Error("API_BASE_URL is required to ingest channel links.");

  const response = await fetchImpl(`${apiBaseUrl.replace(/\/+$/, "")}/bot/ingest`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Bot-Key": botIngestKey,
    },
    body: JSON.stringify({
      url,
      ...(titleHint ? { titleHint: String(titleHint).slice(0, 1000) } : {}),
    }),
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

export async function ingestCatalogLink(
  url,
  { apiBaseUrl, botIngestKey, mediaType = "movie", quality, language, force = false, fetchImpl = fetch } = {},
) {
  if (!botIngestKey) throw new Error("BOT_INGEST_KEY is required to ingest catalog links.");
  if (!apiBaseUrl) throw new Error("API_BASE_URL is required to ingest catalog links.");

  const response = await fetchImpl(`${apiBaseUrl.replace(/\/+$/, "")}/bot/ingest`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Bot-Key": botIngestKey,
    },
    body: JSON.stringify({
      url,
      mediaType,
      ...(quality ? { quality } : {}),
      ...(language ? { language } : {}),
      ...(force ? { force } : {}),
    }),
    signal: AbortSignal.timeout(90_000),
  });

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(`Catalog-link ingest returned non-JSON response (HTTP ${response.status}).`);
  }
  if (!response.ok) {
    throw new Error(result.error || `Catalog-link ingest failed (HTTP ${response.status}).`);
  }
  return result;
}

export async function refreshMediaSources(
  target,
  { apiBaseUrl, botIngestKey, fetchImpl = fetch } = {},
) {
  if (!botIngestKey) throw new Error("BOT_INGEST_KEY is required to refresh media sources.");
  if (!apiBaseUrl) throw new Error("API_BASE_URL is required to refresh media sources.");

  const body = {};
  if (target?.mediaId) body.mediaId = String(target.mediaId);
  else if (target?.tmdbId) body.tmdbId = Number(target.tmdbId);
  else throw new Error("A mediaId or tmdbId is required to refresh media sources.");

  const response = await fetchImpl(`${apiBaseUrl.replace(/\/+$/, "")}/bot/refresh-sources`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Bot-Key": botIngestKey,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(600_000),
  });

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(`Media source refresh returned non-JSON response (HTTP ${response.status}).`);
  }
  if (!response.ok) {
    throw new Error(result.error || `Media source refresh failed (HTTP ${response.status}).`);
  }
  return result;
}

export async function discoverAdditionalQualities(
  mediaId,
  sources,
  options = {},
) {
  const qualities = new Set(
    sources
      .map((source) => {
        const label = String(source?.quality || source?.resolution || "");
        const match = label.match(/\b(2160p|4k|1440p|2k|1080p|720p|480p|360p)\b/i);
        if (!match) return label.trim().toLowerCase();
        const quality = match[1].toLowerCase();
        return quality === "4k" ? "2160p" : quality === "2k" ? "1440p" : quality;
      })
      .filter(Boolean),
  );
  if (qualities.size > 1) {
    return { status: "skipped", reason: "multiple-qualities" };
  }

  const result = await refreshMediaSources({ mediaId }, options);
  if (
    !Number.isFinite(result?.added) ||
    !Number.isFinite(result?.skipped) ||
    !Number.isFinite(result?.failed)
  ) {
    throw new Error("Media source refresh returned an invalid result.");
  }
  return {
    status: "completed",
    added: result.added,
    skipped: result.skipped,
    failed: result.failed,
  };
}

export async function refreshProviderLinks(
  provider,
  { apiBaseUrl, botIngestKey, fetchImpl = fetch } = {},
) {
  if (!botIngestKey) throw new Error("BOT_INGEST_KEY is required to refresh provider links.");
  if (!apiBaseUrl) throw new Error("API_BASE_URL is required to refresh provider links.");

  const response = await fetchImpl(`${apiBaseUrl.replace(/\/+$/, "")}/bot/download-links`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Bot-Key": botIngestKey,
    },
    body: JSON.stringify({ provider }),
    signal: AbortSignal.timeout(600_000),
  });

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(`Provider link refresh returned non-JSON response (HTTP ${response.status}).`);
  }
  if (!response.ok) {
    throw new Error(result.error || `Provider link refresh failed (HTTP ${response.status}).`);
  }
  return result;
}
