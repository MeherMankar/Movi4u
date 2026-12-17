function normalizedKey(title = "") {
  return String(title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export function buildMediaPartGroups(records = []) {
  const groups = new Map();
  for (const record of records) {
    const title = normalizedKey(record.cleanTitle || record.title);
    const part = Number(record.part);
    if (!title || !Number.isInteger(part) || part < 1) continue;
    const mediaType = record.mediaType === "tv" || record.season != null ? "tv" : "movie";
    const year = record.releaseYear == null ? null : Number(record.releaseYear);
    const key = `${title}|${mediaType}|${year ?? ""}`;
    if (!groups.has(key)) {
      groups.set(key, { mediaTitleKey: title, mediaType, releaseYear: year, records: [], parts: new Set() });
    }
    const group = groups.get(key);
    group.records.push(record);
    group.parts.add(part);
  }

  return [...groups.values()]
    .filter((group) => group.parts.size > 1)
    .map((group) => {
      const duplicateParts = [...group.records]
        .map((record) => Number(record.part))
        .filter((part, index, all) => all.indexOf(part) !== index);
      const missingParts = [];
      for (let part = 1; part <= Math.max(...group.parts); part++) {
        if (!group.parts.has(part)) missingParts.push(part);
      }
      const confidence = Math.min(0.99, 0.75 + group.parts.size * 0.05);
      return {
        mediaTitleKey: group.mediaTitleKey,
        mediaType: group.mediaType,
        releaseYear: group.releaseYear,
        telegramMediaIds: group.records.map((record) => String(record.id)).filter(Boolean),
        partNumbers: [...group.parts].sort((a, b) => a - b),
        duplicatePartNumbers: [...new Set(duplicateParts)].sort((a, b) => a - b),
        missingPartNumbers: missingParts,
        confidence,
        manuallyCorrected: false,
      };
    });
}
