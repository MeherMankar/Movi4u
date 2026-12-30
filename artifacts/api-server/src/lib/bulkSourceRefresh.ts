import type { BypassResponse } from "./bypassClient";
import { resolveBypassLinks } from "./bypassResolution";
import type { BypassLinkValidation } from "./bypassResolution";
import { extractVideoQuality, isCamOrTheaterPrint, rankVideoQualityLinks } from "./sourceMetadata";
import { persistRefreshedSourceReference } from "./sourceReferenceUpdate";

type MediaSourceRecord = Record<string, unknown> & { id?: string };

interface BulkSourceRefreshOptions {
  bypass: (url: string) => Promise<BypassResponse>;
  ensurePublic: (url: string) => Promise<URL>;
  resolveDirect: (url: string, quality: string) => Promise<BypassLinkValidation>;
  updateSource: (id: string, changes: Record<string, unknown>) => Promise<unknown>;
}

interface SourceRefreshFailure {
  sourceId: string;
  url: string;
  reason: string;
}

function isProviderUrl(value: unknown, hostLabel: string): value is string {
  if (typeof value !== "string") return false;
  try {
    const labels = new URL(value).hostname.toLowerCase().replace(/\.$/, "").split(".");
    return labels.length >= 2 && labels[labels.length - 2] === hostLabel;
  } catch {
    return false;
  }
}

function sourceRootUrl(source: MediaSourceRecord, hostLabel: string): string | undefined {
  if (isProviderUrl(source.originUrl, hostLabel)) return source.originUrl;
  if (isProviderUrl(source.sourceReference, hostLabel)) return source.sourceReference;
  return undefined;
}

function isTransientBypassFailure(reason: string): boolean {
  return /circuit is open temporarily|HTTP (?:408|425|429|5\d\d)|\b(?:fetch failed|timed? out|network error)\b/i.test(reason);
}

export async function refreshSourcesForProvider(
  sources: MediaSourceRecord[],
  hostLabel: string,
  { bypass, ensurePublic, resolveDirect, updateSource }: BulkSourceRefreshOptions,
): Promise<{
  matched: number;
  updated: number;
  unchanged: number;
  deferred: number;
  stoppedReason?: string;
  failed: SourceRefreshFailure[];
}> {
  const groups = new Map<string, MediaSourceRecord[]>();
  const failed: SourceRefreshFailure[] = [];

  for (const source of sources) {
    const sourceId = typeof source.id === "string" ? source.id : "";
    const url = sourceRootUrl(source, hostLabel);
    if (!sourceId || !url) {
      failed.push({
        sourceId: sourceId || "unknown",
        url: url || String(source.originUrl || source.sourceReference || ""),
        reason: "Source is missing a usable provider URL or source ID.",
      });
      continue;
    }
    const group = groups.get(url) ?? [];
    group.push(source);
    groups.set(url, group);
  }

  let updated = 0;
  let unchanged = 0;
  let deferred = 0;
  let stoppedReason: string | undefined;
  const entries = [...groups.entries()];

  for (let groupIndex = 0; groupIndex < entries.length; groupIndex++) {
    const [rawUrl, group] = entries[groupIndex];
    let stopAfterGroup = false;
    let rootUrl: string;
    try {
      rootUrl = (await ensurePublic(rawUrl)).toString();
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Provider URL is not public.";
      failed.push(...group.map((source) => ({
        sourceId: String(source.id),
        url: rawUrl,
        reason,
      })));
      continue;
    }

    let initial: BypassResponse;
    try {
      initial = await bypass(rootUrl);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Bypass request failed.";
      failed.push(...group.map((source) => ({
        sourceId: String(source.id),
        url: rootUrl,
        reason,
      })));
      if (isTransientBypassFailure(reason)) {
        stoppedReason = reason;
        deferred = entries.slice(groupIndex + 1).reduce((count, [, sourcesForUrl]) => count + sourcesForUrl.length, 0);
        break;
      }
      continue;
    }
    if (!initial.success) {
      failed.push(...group.map((source) => ({
        sourceId: String(source.id),
        url: rootUrl,
        reason: initial.error,
      })));
      if (isTransientBypassFailure(initial.error)) {
        stoppedReason = initial.error;
        deferred = entries.slice(groupIndex + 1).reduce((count, [, sourcesForUrl]) => count + sourcesForUrl.length, 0);
        break;
      }
      continue;
    }

    const resolution = await resolveBypassLinks(initial.links, {
      bypass,
      ensurePublic,
      resolveDirect,
    });
    const candidates = resolution.resolved;
    if (!candidates.length) {
      const reason = resolution.failed[0]?.reason || "No direct media link was found.";
      failed.push(...group.map((source) => ({
        sourceId: String(source.id),
        url: rootUrl,
        reason,
      })));
      stopAfterGroup = resolution.failed.some((item) => isTransientBypassFailure(item.reason));
      if (!stopAfterGroup) continue;
      stoppedReason = resolution.failed.find((item) => isTransientBypassFailure(item.reason))?.reason || reason;
      deferred = entries.slice(groupIndex + 1).reduce((count, [, sourcesForUrl]) => count + sourcesForUrl.length, 0);
      break;
    }

    stopAfterGroup = resolution.failed.some((item) => isTransientBypassFailure(item.reason));
    const usedUrls = new Set<string>();
    for (const source of group) {
      const quality = extractVideoQuality(
        typeof source.resolution === "string" ? source.resolution : undefined,
        typeof source.quality === "string" ? source.quality : undefined,
        typeof source.originalFilename === "string" ? source.originalFilename : undefined,
      );
      const rankedLinks = rankVideoQualityLinks(quality, candidates.map(({ link }) => link));
      const candidate = rankedLinks
        .map((ranked) => candidates.find(
          (resolved) => resolved.link.url === ranked.url &&
            !usedUrls.has(resolved.link.url) &&
            !isCamOrTheaterPrint(
              resolved.link.url,
              resolved.link.fileName,
              resolved.link.name,
              resolved.link.quality,
              source.originalFilename,
              source.quality,
              source.resolution,
            ),
        ))
        .find((resolved) => resolved !== undefined);
      if (!candidate) {
        failed.push({
          sourceId: String(source.id),
          url: rootUrl,
          reason: "No unused direct link matched this source's quality.",
        });
        continue;
      }

      usedUrls.add(candidate.link.url);
      const existingOrigin = isProviderUrl(source.originUrl, hostLabel)
        ? source.originUrl
        : rootUrl;
      const changes = {
        originUrl: existingOrigin,
        status: "available",
        isAvailable: true,
        supportsStreaming: true,
        supportsRange: candidate.validation.source.supportsRange,
        mimeType: candidate.validation.source.mimeType ?? null,
        lastCheckedAt: new Date(),
        expiresAt: null,
      };

      try {
        const persisted = await persistRefreshedSourceReference(
          String(source.id),
          candidate.link.url,
          changes,
          updateSource,
        );
        if (!persisted) {
          failed.push({
            sourceId: String(source.id),
            url: candidate.link.url,
            reason: "Direct link is already assigned to another source.",
          });
        } else if (candidate.link.url === source.sourceReference) {
          unchanged++;
        } else {
          updated++;
        }
      } catch (error) {
        failed.push({
          sourceId: String(source.id),
          url: candidate.link.url,
          reason: error instanceof Error ? error.message : "Could not update source.",
        });
      }
    }
    if (stopAfterGroup) {
      stoppedReason = resolution.failed.find((item) => isTransientBypassFailure(item.reason))?.reason;
      deferred = entries.slice(groupIndex + 1).reduce((count, [, sourcesForUrl]) => count + sourcesForUrl.length, 0);
      break;
    }
  }

  return { matched: sources.length, updated, unchanged, deferred, stoppedReason, failed };
}
