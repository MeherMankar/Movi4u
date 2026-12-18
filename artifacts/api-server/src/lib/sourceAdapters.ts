import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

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

export interface MediaSourceAdapter {
  provider: string;
  capabilities: SourceCapabilities;
  canResolve(reference: string): boolean;
  resolve(reference: string): Promise<ResolvedSource>;
  validate(source: ResolvedSource): Promise<{ status: SourceStatus; source: ResolvedSource }>;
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

export async function assertPublicDestination(rawUrl: string): Promise<URL> {
  const url = validatePlaybackUrl(rawUrl);
  if (/^(?:localhost|.*\.localhost)$/i.test(url.hostname)) {
    throw new Error("Private network destinations are not allowed.");
  }

  const addresses = await lookup(url.hostname, { all: true, verbatim: true });
  if (!addresses.length) throw new Error("Media hostname could not be resolved.");
  if (addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new Error("Private network destinations are not allowed.");
  }
  return url;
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

  async resolve(reference: string): Promise<ResolvedSource> {
    const url = await assertPublicDestination(reference);
    return {
      provider: this.provider,
      playbackType: "direct",
      resolvedUrl: url.toString(),
      supportsRange: false,
      metadata: {},
    };
  }

  async validate(source: ResolvedSource): Promise<{ status: SourceStatus; source: ResolvedSource }> {
    if (!source.resolvedUrl) return { status: "invalid", source };
    if (source.expiresAt && new Date(source.expiresAt).getTime() <= Date.now()) {
      return { status: "expired", source };
    }

    let current = await assertPublicDestination(source.resolvedUrl);
    for (let redirectCount = 0; redirectCount < 5; redirectCount++) {
      let response = await fetch(current, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(Number(process.env.SOURCE_CHECK_TIMEOUT_MS || 10000)),
        headers: { Range: "bytes=0-0" },
      });

      if (response.status === 400 || response.status === 405) {
        await response.body?.cancel();
        response = await fetch(current, {
          method: "GET",
          redirect: "manual",
          signal: AbortSignal.timeout(Number(process.env.SOURCE_CHECK_TIMEOUT_MS || 10000)),
        });
      }

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location) return { status: "unavailable", source };
        current = await assertPublicDestination(new URL(location, current).toString());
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

  async resolve(reference: string): Promise<ResolvedSource> {
    if (!this.canResolve(reference)) throw new Error("Invalid Telegram media reference.");
    if (process.env.ENABLE_TELEGRAM_STREAMING !== "true") {
      throw new Error("Telegram streaming is disabled.");
    }
    return {
      provider: this.provider,
      playbackType: "telegram",
      supportsRange: true,
      metadata: { reference },
    };
  }

  async validate(source: ResolvedSource): Promise<{ status: SourceStatus; source: ResolvedSource }> {
    const reference = String(source.metadata.reference || "");
    if (!this.canResolve(reference)) return { status: "unsupported", source };
    return { status: "available", source };
  }
}
