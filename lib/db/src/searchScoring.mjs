export function normalizeSearchText(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

function levenshteinDistance(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return previous[b.length];
}

export function titleSearchScore(query, item) {
  const normalizedQuery = normalizeSearchText(query);
  const titles = [item.title, ...(Array.isArray(item.metadata?.alternateTitles) ? item.metadata.alternateTitles : [])].filter(Boolean);
  let best = 0;
  for (const title of titles) {
    const normalizedTitle = normalizeSearchText(title);
    if (!normalizedTitle) continue;
    if (normalizedTitle === normalizedQuery) return 1;
    if (normalizedTitle.includes(normalizedQuery)) best = Math.max(best, 0.92);
    else {
      const maxLength = Math.max(normalizedTitle.length, normalizedQuery.length);
      best = Math.max(best, maxLength ? 1 - levenshteinDistance(normalizedTitle, normalizedQuery) / maxLength : 0);
    }
  }
  return best;
}
