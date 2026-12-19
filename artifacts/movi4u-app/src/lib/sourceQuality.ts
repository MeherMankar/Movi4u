export interface QualitySource {
  id: string;
  quality?: string | null;
  resolution?: string | null;
}

export interface SourceQualityGroup<T extends QualitySource> {
  key: string;
  label: string;
  sources: T[];
}

const resolutionPattern = /\b(4k|2160p|1440p|1080p|720p|480p|360p)\b/i;

export function sourceQuality(source: QualitySource): { key: string; label: string } {
  const rawQuality = [source.resolution, source.quality].filter(Boolean).join(" ");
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

export function pickRandomSource<T>(sources: readonly T[]): T | null {
  if (!sources.length) return null;
  return sources[Math.floor(Math.random() * sources.length)];
}
