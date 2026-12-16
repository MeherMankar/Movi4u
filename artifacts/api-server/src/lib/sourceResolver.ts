import {
  DirectMediaAdapter,
  TelegramMediaAdapter,
  type MediaSourceAdapter,
  type ResolvedSource,
  type SourceStatus,
} from "./sourceAdapters";

const adapters: MediaSourceAdapter[] = [
  new DirectMediaAdapter(),
  new TelegramMediaAdapter(),
];

export function findSourceAdapter(provider: string, reference: string): MediaSourceAdapter | null {
  return adapters.find((adapter) =>
    adapter.provider === provider && adapter.canResolve(reference),
  ) ?? null;
}

export function rankResolvedSource(
  source: ResolvedSource & { status: SourceStatus; failures?: number },
) {
  const statusScore = source.status === "available" ? 100 : 0;
  const playbackScore = source.playbackType === "direct" ? 40 : source.playbackType === "hls" ? 30 : 20;
  const rangeScore = source.supportsRange ? 30 : 0;
  const expiryScore = source.expiresAt
    ? (new Date(source.expiresAt).getTime() > Date.now() ? 20 : 0)
    : 10;
  const failureScore = Math.max(0, 20 - (source.failures ?? 0) * 5);
  return statusScore + playbackScore + rangeScore + expiryScore + failureScore;
}
