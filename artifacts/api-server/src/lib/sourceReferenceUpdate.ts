import { isDuplicateKeyError } from "@workspace/db/mongo";
import { requiresProviderPageResolution } from "./sourceAdapters";

type UpdateSource = (sourceId: string, changes: Record<string, unknown>) => Promise<unknown>;

export function isDefinitiveSourceFailureStatus(status: number): boolean {
  return [401, 403, 404, 410].includes(status);
}

export function isTransientSourceFailureStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

export function canRefreshSourceReference(source: Record<string, unknown>): boolean {
  return (typeof source.originUrl === "string" && source.originUrl.trim().length > 0) ||
    (typeof source.sourceReference === "string" && requiresProviderPageResolution(source.sourceReference));
}

export async function persistRefreshedSourceReference(
  sourceId: string,
  sourceReference: string,
  changes: Record<string, unknown>,
  updateSource: UpdateSource,
): Promise<boolean> {
  try {
    await updateSource(sourceId, { sourceReference, ...changes });
    return true;
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;
    await updateSource(sourceId, changes);
    return false;
  }
}
