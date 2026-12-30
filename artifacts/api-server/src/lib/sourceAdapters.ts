import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { getTelegramBotFileInfo } from "./telegramBotApi";
import { hasTelegramBotMtprotoCredentials } from "./telegramStream";
import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import { bypassUrl } from "./bypassClient";

export type SourceStatus = "available" | "expired" | "unsupported" | "unavailable" | "unauthorized" | "invalid";
export type PlaybackType = "direct" | "telegram" | "hls";

export type SourceErrorCode =
  | "SOURCE_NOT_FOUND"
  | "SOURCE_UNAVAILABLE"
  | "SOURCE_TIMEOUT"
  | "SOURCE_UNAUTHORIZED"
  | "INVALID_MEDIA"
  | "UNSUPPORTED_FORMAT"
  | "RANGE_NOT_SUPPORTED"
  | "PROVIDER_ERROR"
  | "NETWORK_ERROR"
  | "STREAM_INTERRUPTED";

export class SourceAdapterError extends Error {
  constructor(public code: SourceErrorCode, message = code) {
    super(message);
    this.name = "SourceAdapterError";
  }
}

export interface SourceCapabilities {
  supportsRange: boolean;
  supportsSeeking: boolean;
  supportsHead: boolean;
  supportsKnownContentLength: boolean;
  supportsContentTypeDiscovery: boolean;
  supportsCancellation: boolean;
  supportsStreaming: boolean;
  supportsSubtitles: boolean;
}

export interface ResolvedSource {
  provider: string;
  playbackType: PlaybackType;
  resolvedUrl?: string;
  mimeType?: string;
  supportsRange: boolean;
  capabilities?: Partial<SourceCapabilities>;
  expiresAt?: string;
  metadata: Record<string, unknown>;
}

const providerPageCache = new Map<string, { url: string; expiresAt: number }>();
const providerPageResolutions = new Map<string, Promise<string>>();

export function requiresProviderPageResolution(reference: string): boolean {
  try {
    const hostname = new URL(reference).hostname.toLowerCase();
    const labels = hostname.replace(/\.$/, "").split(".");
    return (
      (labels.length >= 2 && [
        "appdrive", "drivefire", "drivehub", "hubcloud", "hubdrive", "katdrive",
        "gdflix", "gdtot", "gdshare", "gcloud", "filepress", "pressbee", "vifix",
        "dotflix", "dtflix", "eonmovies", "filesdl", "sharer", "toxcloud",
        "multiup", "multiup2", "goflix", "drivecloud", "filebee", "nexdrive",
        "uploadhub", "extralink",
      ].includes(labels[labels.length - 2])) ||
      ["buzzheavier.com", "vikingfile.com", "nexdrive.fit", "nexdrive.beer", "howblogs.xyz"]
        .some((domain) => hostname === domain || hostname.endsWith(`.${domain}`))
    );
  } catch {
    return false;
  }
}

async function resolveProviderPageUncached(current: URL, quality: string, signal?: AbortSignal): Promise<string> {
  for (let attempt = 0; requiresProviderPageResolution(current.toString()) && attempt < 3; attempt += 1) {
    const bypass = await bypassUrl(current.toString(), { force: true, signal });
    if (!bypass.success) {
      throw new Error(`Provider link could not be resolved: ${bypass.error}`);
    }

    const candidates = bypass.links
      .filter((link) => {
        try {
          const candidate = new URL(link.url);
          return ["http:", "https:"].includes(candidate.protocol) && candidate.href !== current.href;
        } catch {
          return false;
        }
      })
      .sort((left, right) => {
        if (!quality) return 0;
        const target = quality.toLowerCase();
        const leftMatches = [left.quality, left.name, left.fileName].some((value) =>
          value?.toLowerCase().includes(target)
        );
        const rightMatches = [right.quality, right.name, right.fileName].some((value) =>
          value?.toLowerCase().includes(target)
        );
        return Number(rightMatches) - Number(leftMatches);
      });

    let resolved: URL | null = null;
    for (const candidate of candidates) {
      try {
        resolved = await assertPublicDestination(candidate.url, signal);
        break;
      } catch {
        continue;
      }
    }
    if (!resolved) throw new Error("Provider bypass returned no public file URL.");
    current = resolved;
  }
  if (requiresProviderPageResolution(current.toString())) {
    throw new Error("Provider bypass did not resolve to a file URL.");
  }
  return current.toString();
}

export async function resolveProviderPage(
  rawUrl: string,
  quality = "",
  forceRefresh = false,
  signal?: AbortSignal,
): Promise<string> {
  let current = await assertPublicDestination(rawUrl, signal);
  if (!requiresProviderPageResolution(current.toString())) return current.toString();

  const key = `${current.href}|${quality.toLowerCase()}|${forceRefresh}`;
  const cached = providerPageCache.get(key);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) return cached.url;
  if (signal) return resolveProviderPageUncached(current, quality, signal);

  let pending = providerPageResolutions.get(key);
  if (!pending) {
    pending = resolveProviderPageUncached(current, quality).then((url) => {
      providerPageCache.set(key, { url, expiresAt: Date.now() + 60_000 });
      if (forceRefresh) {
        providerPageCache.set(`${current.href}|${quality.toLowerCase()}|false`, {
          url,
          expiresAt: Date.now() + 60_000,
        });
      }
      if (providerPageCache.size > 500) {
        const oldestKey = providerPageCache.keys().next().value;
        if (oldestKey) providerPageCache.delete(oldestKey);
      }
      return url;
    }).finally(() => providerPageResolutions.delete(key));
    providerPageResolutions.set(key, pending);
  }
  return pending;
}

export interface MediaSourceAdapter {
  provider: string;
  capabilities: SourceCapabilities;
  canResolve(reference: string): boolean;
  resolve(reference: string, quality?: string, context?: {
    telegramFileId?: string;
    fileSize?: number;
    signal?: AbortSignal;
  }): Promise<ResolvedSource>;
  validate(source: ResolvedSource, signal?: AbortSignal): Promise<{ status: SourceStatus; source: ResolvedSource }>;
}

export function canStreamTelegramSource(source: { telegramFileId?: unknown }): boolean {
  return process.env.ENABLE_TELEGRAM_STREAMING === "true" ||
    (Boolean(process.env.TELEGRAM_BOT_TOKEN) && typeof source.telegramFileId === "string" && source.telegramFileId.length > 0) ||
    hasTelegramBotMtprotoCredentials();
}

function isPrivateAddress(address: string): boolean {
  const normalized = address.toLowerCase();
  if (isIP(address) === 0) return true;
  if (address === "0.0.0.0" || normalized === "::") return true;
  if (normalized === "::1" || normalized === "0:0:0:0:0:0:0:1") return true;
  if (/^(?:10|127)\./.test(address)) return true;
  if (/^169\.254\./.test(address)) return true;
  if (/^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(address)) return true;
  if (/^172\.(?:1[6-9]|2\d|3[01])\./.test(address)) return true;
  if (/^192\.168\./.test(address)) return true;
  if (/^::(?:ffff:)?(?:10|127)\./.test(normalized)) return true;
  if (/^::(?:ffff:)?169\.254\./.test(normalized)) return true;
  if (/^fc(?:00|[a-f\d]{2}):/i.test(normalized) || /^fe80:/i.test(normalized)) return true;
  if (/^(?:224|2[3-5]\d)\./.test(address)) return true;
  if (/^(?:2[4-5]\d)\./.test(address)) return true;
  if (/^::(?:ffff:)?(?:0|224|25[0-5])\./.test(normalized)) return true;
  if (normalized.startsWith("ff")) return true;
  return false;
}

export function validatePlaybackUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("Invalid media URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Only HTTP(S) media URLs are supported.");
  }
  if (url.username || url.password) {
    throw new Error("URLs containing embedded credentials are not allowed.");
  }
  if (!url.hostname) throw new Error("Media URL has no hostname.");
  if (url.port && !["80", "443"].includes(url.port)) {
    throw new Error("Non-standard media ports are not allowed.");
  }
  return url;
}

function awaitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);

  return new Promise<T>((resolve, reject) => {
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const onAbort = () => {
      cleanup();
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        cleanup();
        reject(error);
      },
    );
  });
}

export async function assertPublicDestination(rawUrl: string, signal?: AbortSignal): Promise<URL> {
  const url = validatePlaybackUrl(rawUrl);
  if (/^(?:localhost|.*\.localhost)$/i.test(url.hostname)) {
    throw new Error("Private network destinations are not allowed.");
  }

  const addresses = await awaitWithAbort(lookup(url.hostname, { all: true, verbatim: true }), signal);
  if (!addresses.length) throw new Error("Media hostname could not be resolved.");
  if (addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new Error("Private network destinations are not allowed.");
  }
  return url;
}

async function resolvePinnedAddress(url: URL, signal?: AbortSignal): Promise<{ address: string; family: number }> {
  const addresses = await awaitWithAbort(lookup(url.hostname, { all: true, verbatim: true }), signal);
  if (!addresses.length) throw new Error("Media hostname could not be resolved.");
  if (addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new Error("Private network destinations are not allowed.");
  }
  const selected = addresses[0];
  return { address: selected.address, family: selected.family };
}

function requestHeaders(init: RequestInit): Record<string, string> {
  const result: Record<string, string> = { Host: "" };
  if (init.headers instanceof Headers) {
    init.headers.forEach((value, key) => { result[key] = value; });
  } else if (Array.isArray(init.headers)) {
    for (const [key, value] of init.headers) result[key] = value;
  } else if (init.headers) {
    for (const [key, value] of Object.entries(init.headers)) result[key] = String(value);
  }
  delete result.Host;
  delete result.host;
  return result;
}

function nodeRequest(url: URL, address: string, init: RequestInit): Promise<globalThis.Response & { url: string }> {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === "https:" ? https : http;
    const headers = requestHeaders(init);
    headers.Host = url.host;
    const request = transport.request({
      protocol: url.protocol,
      hostname: address,
      port: url.port || (url.protocol === "https:" ? 443 : 80),
      method: init.method || "GET",
      path: `${url.pathname}${url.search}`,
      headers,
      servername: url.protocol === "https:" ? url.hostname : undefined,
      signal: init.signal || undefined,
    }, (incoming) => {
      const responseHeaders = new Headers();
      for (const [key, value] of Object.entries(incoming.headers)) {
        if (Array.isArray(value)) for (const item of value) responseHeaders.append(key, item);
        else if (value !== undefined) responseHeaders.set(key, String(value));
      }
      const status = incoming.statusCode || 0;
      const body = ["HEAD", "204", "304"].includes(init.method?.toUpperCase() || "") ||
        status === 204 || status === 304
        ? null
        : Readable.toWeb(incoming) as ReadableStream<Uint8Array>;
      const response = new Response(body, { status, headers: responseHeaders }) as globalThis.Response & { url: string };
      Object.defineProperty(response, "url", { configurable: true, value: url.toString() });
      resolve(response);
    });
    request.on("error", reject);
    request.end();
  });
}

export async function fetchPinnedPublicUrl(rawUrl: string, init: RequestInit = {}): Promise<globalThis.Response> {
  const signal = init.signal ?? undefined;
  let current = await assertPublicDestination(rawUrl, signal);
  for (let redirects = 0; redirects < 5; redirects++) {
    const { address } = await resolvePinnedAddress(current, signal);
    const response = await nodeRequest(current, address, init);
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) return response;
      await response.body?.cancel();
      current = await assertPublicDestination(new URL(location, current).toString(), signal);
      continue;
    }
    return response;
  }
  throw new Error("Too many redirects.");
}

export class DirectMediaAdapter implements MediaSourceAdapter {
  provider = "direct";
  capabilities: SourceCapabilities = {
    supportsRange: false,
    supportsSeeking: false,
    supportsHead: true,
    supportsKnownContentLength: true,
    supportsContentTypeDiscovery: true,
    supportsCancellation: true,
    supportsStreaming: true,
    supportsSubtitles: false,
  };

  canResolve(reference: string): boolean {
    try {
      const url = validatePlaybackUrl(reference);
      if (/^(?:localhost|.*\.localhost)$/i.test(url.hostname)) return false;
      if (/^(?:10|127)\./.test(url.hostname)) return false;
      if (/^169\.254\./.test(url.hostname)) return false;
      if (/^172\.(?:1[6-9]|2\d|3[01])\./.test(url.hostname)) return false;
      if (/^192\.168\./.test(url.hostname)) return false;
      if (/^\[?::|^0:/.test(url.hostname)) return false;
      return true;
    } catch {
      return false;
    }
  }

  async resolve(
    reference: string,
    quality = "",
    context?: { telegramFileId?: string; fileSize?: number; signal?: AbortSignal },
  ): Promise<ResolvedSource> {
    const publicUrl = await assertPublicDestination(reference, context?.signal);
    const url = requiresProviderPageResolution(publicUrl.toString())
      ? new URL(await resolveProviderPage(publicUrl.toString(), quality, false, context?.signal))
      : publicUrl;
    return {
      provider: this.provider,
      playbackType: "direct",
      resolvedUrl: url.toString(),
      supportsRange: false,
      metadata: {},
    };
  }

  async validate(source: ResolvedSource, signal?: AbortSignal): Promise<{ status: SourceStatus; source: ResolvedSource }> {
    if (!source.resolvedUrl) return { status: "invalid", source };
    if (source.expiresAt && new Date(source.expiresAt).getTime() <= Date.now()) {
      return { status: "expired", source };
    }

    let current = await assertPublicDestination(source.resolvedUrl, signal);
    const configuredTimeout = Number(process.env.SOURCE_CHECK_TIMEOUT_MS || 10000);
    const probeTimeout = signal ? Math.min(configuredTimeout, 6000) : configuredTimeout;
    const probeSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(probeTimeout)])
      : AbortSignal.timeout(probeTimeout);
    for (let redirectCount = 0; redirectCount < 5; redirectCount++) {
      let response = await fetch(current, {
        method: "GET",
        redirect: "manual",
        signal: probeSignal,
        headers: { Range: "bytes=0-0" },
      });

      if (response.status === 400 || response.status === 405) {
        await response.body?.cancel();
        response = await fetch(current, {
          method: "GET",
          redirect: "manual",
          signal: probeSignal,
        });
      }

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location) return { status: "unavailable", source };
        current = await assertPublicDestination(new URL(location, current).toString(), signal);
        continue;
      }

      if (response.status === 401 || response.status === 403) {
        return { status: "unauthorized", source };
      }
      if (response.status === 404 || response.status === 410) {
        return { status: "expired", source };
      }
      if (!response.ok && response.status !== 206) {
        return { status: "unavailable", source };
      }

      await response.body?.cancel();

      const contentType = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
      const browserCompatible =
        !contentType ||
        contentType.startsWith("video/") ||
        contentType === "application/octet-stream";
      if (!browserCompatible) return { status: "unsupported", source };
      const contentRange = response.headers.get("content-range");
      const rangeTotal = contentRange?.match(/\/(\d+)$/)?.[1];
      const contentLength = response.headers.get("content-length");
      const reportedSize = rangeTotal
        ? Number(rangeTotal)
        : response.status === 206
        ? NaN
        : Number(contentLength);

      return {
        status: "available",
        source: {
          ...source,
          resolvedUrl: current.toString(),
          mimeType: contentType || source.mimeType,
          supportsRange:
            response.status === 206 ||
            response.headers.get("accept-ranges")?.toLowerCase() === "bytes",
          metadata: {
            ...source.metadata,
            contentLength: response.headers.get("content-length"),
            fileSize: Number.isSafeInteger(reportedSize) && reportedSize > 0
              ? reportedSize
              : source.metadata.fileSize,
            acceptedRanges: response.headers.get("accept-ranges"),
          },
        },
      };
    }
    return { status: "unavailable", source };
  }
}

export class TelegramMediaAdapter implements MediaSourceAdapter {
  provider = "telegram";
  capabilities: SourceCapabilities = {
    supportsRange: true,
    supportsSeeking: true,
    supportsHead: true,
    supportsKnownContentLength: true,
    supportsContentTypeDiscovery: true,
    supportsCancellation: true,
    supportsStreaming: true,
    supportsSubtitles: false,
  };

  canResolve(reference: string): boolean {
    return /^telegram:(?:channel|chat):-?\d+:\d+$/.test(reference);
  }

  async resolve(
    reference: string,
    _quality = "",
    context?: { telegramFileId?: string; fileSize?: number; signal?: AbortSignal },
  ): Promise<ResolvedSource> {
    if (!this.canResolve(reference)) throw new Error("Invalid Telegram media reference.");
    const fileId = context?.telegramFileId || "";
    const userbotEnabled = process.env.ENABLE_TELEGRAM_STREAMING === "true";
    const botApiAvailable = Boolean(fileId && process.env.TELEGRAM_BOT_TOKEN && !userbotEnabled);
    const botMtprotoAvailable = hasTelegramBotMtprotoCredentials() && !userbotEnabled;
    if (!botApiAvailable && !botMtprotoAvailable && !userbotEnabled) {
      throw new Error("Telegram streaming is disabled.");
    }
    return {
      provider: this.provider,
      playbackType: "telegram",
      supportsRange: true,
      metadata: {
        reference,
        fileId,
        fileSize: context?.fileSize,
        transport: botApiAvailable ? "bot-api" : botMtprotoAvailable ? "bot-mtproto" : "userbot",
      },
    };
  }

  async validate(source: ResolvedSource, _signal?: AbortSignal): Promise<{ status: SourceStatus; source: ResolvedSource }> {
    const reference = String(source.metadata.reference || "");
    if (!this.canResolve(reference)) return { status: "unsupported", source };
    if (source.metadata.transport === "bot-api") {
      try {
        const info = await getTelegramBotFileInfo(String(source.metadata.fileId || ""), {
          knownFileSize: Number(source.metadata.fileSize),
        });
        return {
          status: "available",
          source: {
            ...source,
            supportsRange: true,
            metadata: { ...source.metadata, fileSize: info.fileSize },
          },
        };
      } catch (error) {
        if (error instanceof Error && "statusCode" in error && error.statusCode === 413) {
          if (hasTelegramBotMtprotoCredentials()) {
            return {
              status: "available",
              source: {
                ...source,
                metadata: { ...source.metadata, transport: "bot-mtproto" },
              },
            };
          }
          return {
            status: "unsupported",
            source: {
              ...source,
              metadata: { ...source.metadata, streamingError: error.message },
            },
          };
        }
        return { status: "unavailable", source };
      }
    }
    return { status: "available", source };
  }
}
