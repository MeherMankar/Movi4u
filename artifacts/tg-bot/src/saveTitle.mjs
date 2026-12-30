/**
 * Extract a clean TMDB search title from a raw filename or page title.
 * Returns { title, isSeries } — isSeries=true when the filename contains season/episode markers.
 */
export function extractSaveTitle(raw) {
  if (!raw || raw.length < 2) return null;
  const text = String(raw).trim();
  const generics = [
    'google drive files sharing',
    'gdrive',
    'file sharing',
    'download page',
    'index of',
    'untitled',
    'unknown',
    'hubcloud',
    'hubdrive',
  ];
  if (generics.some(g => raw.toLowerCase().includes(g))) return null;
  if (/^https?:\/\//i.test(text)) return null;
  // Provider box IDs are opaque storage identifiers, not movie titles.
  const compact = text.replace(/[\s._-]/g, '');
  const hasMediaExtension = /\.(mkv|mp4|avi|mov|wmv|flv|webm|ts)(?:$|[?#])/i.test(text);
  const hasReleaseYear = /\b(19\d{2}|20\d{2})\b/.test(text);
  if (/^[a-z0-9]{12,}$/i.test(compact) && !hasMediaExtension && !hasReleaseYear) return null;
  if (/^[a-f\d]{8,}$/i.test(text) && !text.includes(' ')) return null;

  // Detect series before stripping — S01, S01E01, Season 1, E(01-08) etc.
  const isSeries = /\b(s\d{1,2}|season\s*\d|e\d{1,2}|episode\s*\d|\d+x\d+)/i.test(raw);

  let title = raw
    .replace(/^@[\w]{3,}\s*[-–—:|]\s*/u, '')
    .replace(/\.(mkv|mp4|avi|mov|wmv|flv|webm|ts)$/i, '')
    // Strip year in brackets
    .replace(/[\[\(]\d{4}[\]\)].*$/i, '')
    // Strip season/episode notation: S03E01, S03 E(01-08), Season 3 Episode 1, E01-08
    .replace(/\b(s\d{1,2}\s*e[\d\-\(\)]+|s\d{1,2}|season\s*\d+(\s*episode\s*\d+)?|e\d{1,2}[\d\-\(\)]*|\d+x\d+)\b.*/i, '')
    // Strip quality/encoding tags and everything after
    .replace(/\b(1080p|720p|480p|2160p|4k|hdr|bluray|webrip|web[-_]dl|dvdrip|hdcam|jhs|x265|x264|hevc|avc|hindi|english|tamil|telugu|dubbed|sub|complete|pack)\b.*/i, '')
    .replace(/[._]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return title.length >= 2 ? { title, isSeries } : null;
}

export function extractSaveYear(raw) {
  if (!raw) return undefined;
  const match = raw.match(/\b(19\d{2}|20\d{2})\b/);
  return match ? Number(match[1]) : undefined;
}

export function saveTitleFromUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    const slug = decodeURIComponent(url.pathname.split("/").filter(Boolean).at(-1) || "");
    if (!/[-_]/.test(slug)) return null;
    return slug.replace(/[-_]+/g, " ");
  } catch {
    return null;
  }
}


export function buildSaveTitleCandidates(inputUrl, bypass) {
  return [
    bypass?.fileName,
    bypass?.title,
    ...(bypass?.links || []).flatMap((link) => [link.fileName, link.name]),
    saveTitleFromUrl(inputUrl),
  ].filter((value) => typeof value === 'string' && value.trim());
}

export function mergeDuduxTitleMetadata(result, metadata) {
  if (!metadata?.title && !metadata?.fileName) return result;
  return {
    ...result,
    title: metadata.title || result.title,
    fileName: metadata.fileName || metadata.title || result.fileName,
  };
}
