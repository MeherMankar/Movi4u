export interface QualitySource {
  id: string;
  quality?: string | null;
  resolution?: string | null;
  label?: string | null;
  originalFilename?: string | null;
  format?: string | null;
  container?: string | null;
  mimeType?: string | null;
}

export interface SourceQualityGroup<T extends QualitySource> {
  key: string;
  label: string;
  sources: T[];
}

const resolutionPattern = /\b(4k|2160p|1440p|1080p|720p|480p|360p)\b/i;

export function sourceQuality(source: QualitySource): { key: string; label: string } {
  const rawQuality = [
    source.resolution,
    source.quality,
    source.label,
    source.originalFilename,
  ].filter(Boolean).join(" ");
  const match = rawQuality.match(resolutionPattern);
  if (match) {
    const normalized = match[1].toLowerCase();
    const key = normalized === "4k" ? "2160p" : normalized;
    return { key, label: key };
  }

  const fallback = source.resolution?.trim() || source.quality?.trim();
  if (fallback) {
    const key = fallback.toLowerCase().replace(/\s+/g, " ");
    return { key, label: fallback };
  }

  return { key: `unknown:${source.id}`, label: "Quality unknown" };
}

export function groupSourcesByQuality<T extends QualitySource>(
  sources: readonly T[],
): SourceQualityGroup<T>[] {
  const groups = new Map<string, SourceQualityGroup<T>>();
  for (const source of sources) {
    const quality = sourceQuality(source);
    const group = groups.get(quality.key);
    if (group) {
      group.sources.push(source);
    } else {
      groups.set(quality.key, { ...quality, sources: [source] });
    }
  }
  return [...groups.values()];
}

export function pickRandomSource<T extends QualitySource>(sources: readonly T[]): T | null {
  if (!sources.length) return null;
  const codecRank = (source: QualitySource) => {
    const description = [
      source.quality,
      source.resolution,
      source.label,
      source.originalFilename,
      source.format,
      source.container,
      source.mimeType,
    ].filter(Boolean).join(" ");
    if (/\b(?:x264|h\.?264|avc1?)\b/i.test(description)) return 2;
    if (/\b(?:x265|h\.?265|hevc|hev1|hvc1)\b/i.test(description)) return 0;
    return 1;
  };
  const bestRank = Math.max(...sources.map(codecRank));
  const preferred = sources.filter((source) => codecRank(source) === bestRank);
  return preferred[Math.floor(Math.random() * preferred.length)];
}

export function pickPreferredSource<T extends QualitySource>(sources: readonly T[]): T | null {
  if (!sources.length) return null;
  const codecRank = (source: QualitySource) => {
    const description = [
      source.quality,
      source.resolution,
      source.label,
      source.originalFilename,
      source.format,
      source.container,
      source.mimeType,
    ].filter(Boolean).join(" ");
    if (/\b(?:x264|h\.?264|avc1?)\b/i.test(description)) return 2;
    if (/\b(?:x265|h\.?265|hevc|hev1|hvc1)\b/i.test(description)) return 0;
    return 1;
  };
  const bestRank = Math.max(...sources.map(codecRank));
  return sources.find((source) => codecRank(source) === bestRank) ?? null;
}
