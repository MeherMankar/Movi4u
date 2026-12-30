import type { BypassLink, BypassResponse } from "./bypassClient";
import { requiresProviderPageResolution, type ResolvedSource, type SourceStatus } from "./sourceAdapters";

export interface BypassLinkValidation {
  status: SourceStatus;
  source: ResolvedSource;
}

export interface ResolvedBypassLink {
  link: BypassLink;
  validation: BypassLinkValidation;
}

interface ResolveBypassLinksOptions {
  bypass: (url: string) => Promise<BypassResponse>;
  resolveDirect: (url: string, quality: string) => Promise<BypassLinkValidation>;
  ensurePublic: (url: string) => Promise<URL>;
  maxDepth?: number;
  maxUrls?: number;
}

function createRequestLimiter(limit: number) {
  let active = 0;
  const waiting: Array<() => void> = [];
  return async function run<T>(operation: () => Promise<T>): Promise<T> {
    if (active >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    active++;
    try {
      return await operation();
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
}

export async function resolveBypassLinks(
  initialLinks: BypassLink[],
  {
    bypass,
    resolveDirect,
    ensurePublic,
    maxDepth = 5,
    maxUrls = 60,
  }: ResolveBypassLinksOptions,
): Promise<{ resolved: ResolvedBypassLink[]; failed: Array<{ url: string; reason: string }> }> {
  const resolved: ResolvedBypassLink[] = [];
  const failed: Array<{ url: string; reason: string }> = [];
  const visited = new Set<string>();
  let visitedCount = 0;
  const withRequestLimit = createRequestLimiter(4);

  async function visit(link: BypassLink, depth: number, inherited: BypassLink): Promise<void> {
    let publicUrl: URL;
    try {
      publicUrl = await withRequestLimit(() => ensurePublic(link.url));
    } catch (error) {
      failed.push({
        url: link.url,
        reason: error instanceof Error ? error.message : "URL is not a public HTTP(S) destination.",
      });
      return;
    }

    const url = publicUrl.toString();
    if (visited.has(url)) return;
    if (visitedCount >= maxUrls) {
      failed.push({ url, reason: `Bypass chain exceeded the ${maxUrls}-URL limit.` });
      return;
    }
    visited.add(url);
    visitedCount++;

    const current: BypassLink = {
      ...inherited,
      ...link,
      url,
      name: link.name || inherited.name,
      fileName: link.fileName || inherited.fileName,
      quality: link.quality || inherited.quality,
      size: link.size || inherited.size,
    };

    let validation: BypassLinkValidation | undefined;
    try {
      validation = await withRequestLimit(() => resolveDirect(url, String(current.quality || "")));
    } catch {
      validation = undefined;
    }

    if (validation?.status === "available" && validation.source.resolvedUrl) {
      resolved.push({
        link: { ...current, url: validation.source.resolvedUrl },
        validation,
      });
      return;
    }

    if (depth >= maxDepth) {
      failed.push({ url, reason: `No direct media link was found within ${maxDepth} bypass steps.` });
      return;
    }

    let next: BypassResponse;
    try {
      next = await withRequestLimit(() => bypass(url));
    } catch (error) {
      failed.push({
        url,
        reason: error instanceof Error ? error.message : "Bypass request failed.",
      });
      return;
    }
    if (!next.success) {
      failed.push({ url, reason: next.error });
      return;
    }
    if (!next.links.length) {
      failed.push({ url, reason: "Bypass returned no further links." });
      return;
    }

    const childInherited = requiresProviderPageResolution(url)
      ? { ...current, resolverPageUrl: url }
      : current;
    await Promise.all(next.links.map((child) => visit(child, depth + 1, childInherited)));
  }

  await Promise.all(initialLinks.map((link) => visit(link, 0, link)));

  return { resolved, failed };
}
