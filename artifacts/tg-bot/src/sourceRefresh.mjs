export async function persistRenewedSourceLink({
  source,
  sourceReference,
  originUrl,
  updateSource,
  isDuplicateKeyError,
}) {
  if (!source?.id || typeof sourceReference !== "string" || !sourceReference) {
    throw new TypeError("A source ID and refreshed source URL are required.");
  }

  const changes = {
    sourceReference,
    originUrl: typeof source.originUrl === "string" && source.originUrl.trim()
      ? source.originUrl
      : originUrl,
    lastCheckedAt: new Date(),
  };

  try {
    const updated = await updateSource(String(source.id), changes);
    return updated !== null && updated !== undefined;
  } catch (error) {
    if (isDuplicateKeyError(error)) return false;
    throw error;
  }
}
