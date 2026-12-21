const YEAR_RE = /\b((?:19|20)\d{2})\b/i;
const QUALITY_RE = /\b(2160p|4k|1080p|720p|480p|360p)\b/i;
const CODEC_RE = /\b(x265|x264|hevc|av1|h\.?265|h\.?264)\b/i;
const SOURCE_RE = /\b(web[- ]?dl|web[- ]?rip|bluray|bdrip|dvdrip|hdtv|hdts|camrip|webrip)\b/i;
const LANGUAGE_RE = /\b(hindi|telugu|tamil|english|malayalam|kannada|marathi|punjabi|gujarati|bengali|korean|japanese|chinese|spanish|french|german|arabic|russian|portuguese)\b/i;
const SEASON_RE = /\b(?:s|season\s*)0*(\d{1,2})(?!\d)/i;
const EPISODE_RE = /\b(?:e|ep(?:isode)?\s*)0*(\d{1,3})(?!\d)/i;
const SXEX_RE = /\bS0*(\d{1,2})E0*(\d{1,3})(?!\d)/i;
const PART_RE = /\b(?:part|pt|cd|disc|disk)[.\s_-]*(\d{1,2})\b/i;

function cleanTitle(text) {
  return text
    .replace(/\.(mkv|mp4|avi|mov|wmv|flv|webm|ts)$/i, "")
    .replace(YEAR_RE, "")
    .replace(SEASON_RE, "")
    .replace(EPISODE_RE, "")
    .replace(PART_RE, "")
    .replace(/\bV\d+(?=[._\s-]*(?:2160p|4k|1080p|720p|480p|360p)\b).*$/i, "")
    .replace(/\b(2160p|4k|1080p|720p|480p|360p|x265|x264|hevc|av1|web[- ]?dl|web[- ]?rip|bluray|bdrip|dvdrip|hdtv|hdts|camrip|hindi|telugu|tamil|english|malayalam|kannada|marathi|punjabi|gujarati|bengali|korean|japanese|chinese|spanish|french|german|arabic|russian|portuguese)\b.*$/i, "")
    .replace(/\(\s*\)|\[\s*\]|\{\s*\}/g, "")
    .replace(/[._]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripChannelPrefix(text, channelNames) {
  const source = String(text || "").replace(/^\s*#\s*/, "");
  const names = [...new Set(
    channelNames
      .map((name) => String(name || "").trim().replace(/^@+/, ""))
      .filter(Boolean),
  )].sort((a, b) => b.length - a.length);

  for (const name of names) {
    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const prefix = new RegExp(`^\\s*@?${escapedName}\\s*[-:|·]\\s*`, "i");
    if (prefix.test(source)) return source.replace(prefix, "");
  }

  return source.replace(/^\s*@[a-z0-9_]{2,}\s*(?:[-:|·]\s*|\s+)/i, "");
}

export function parseFileName(fileName = "", { channelNames = [] } = {}) {
  const originalFilename = String(fileName || "");
  const text = stripChannelPrefix(originalFilename, channelNames);
  const year = text.match(YEAR_RE)?.[1] || null;
  const rawQuality = text.match(QUALITY_RE)?.[1]?.toLowerCase() || null;
  const quality = rawQuality === "4k" ? "2160p" : rawQuality;
  const codec = text.match(CODEC_RE)?.[1]?.toLowerCase() || null;
  const source = text.match(SOURCE_RE)?.[1]?.toLowerCase() || null;
  const language = text.match(LANGUAGE_RE)?.[1]?.toLowerCase() || null;
  const sxex = text.match(SXEX_RE);
  const season = sxex?.[1]
    ? Number(sxex[1])
    : text.match(SEASON_RE)?.[1]
      ? Number(text.match(SEASON_RE)[1])
      : null;
  const episode = sxex?.[2]
    ? Number(sxex[2])
    : text.match(EPISODE_RE)?.[1]
      ? Number(text.match(EPISODE_RE)[1])
      : null;
  const part = text.match(PART_RE)?.[1] ? Number(text.match(PART_RE)[1]) : null;
  const title = cleanTitle(text);
  const extensionMatch = text.match(/\.([a-z0-9]{2,5})$/i);
  const normalizedTitle = title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const ambiguous = !title || (!year && season === null && !/[\w]/.test(title));
  return {
    title,
    originalFilename,
    normalizedTitle,
    alternateTitles: [],
    year: year ? Number(year) : null,
    releaseYear: year ? Number(year) : null,
    mediaType: season || episode ? "tv" : "movie",
    quality,
    videoQuality: quality,
    codec,
    source,
    releaseType: source,
    language,
    audioLanguage: language,
    subtitleLanguages: [],
    season,
    episode,
    part,
    category: season || episode ? "series" : "movie",
    fileExtension: extensionMatch ? `.${extensionMatch[1].toLowerCase()}` : null,
    fileSize: null,
    detectionConfidence: ambiguous ? "low" : (title && (year || season || episode || quality || language) ? "medium" : "high"),
    metadataSource: "detected",
    verified: false,
  };
}

export function semanticKey(parsed) {
  if (!parsed.title) return "";
  const parts = [
    parsed.title.toLowerCase().replace(/[^a-z0-9]+/g, ""),
    parsed.season ? `s${parsed.season}` : "",
    parsed.episode ? `e${parsed.episode}` : "",
    parsed.quality ?? "",
  ];
  return parts.join(":");
}
