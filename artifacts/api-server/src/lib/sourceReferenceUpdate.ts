import { isDuplicateKeyError } from "@workspace/db/mongo";

type UpdateSource = (sourceId: string, changes: Record<string, unknown>) => Promise<unknown>;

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
