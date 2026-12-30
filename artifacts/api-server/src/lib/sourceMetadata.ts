const SIZE_UNITS: Record<string, number> = {
  "": 1,
  b: 1,
  byte: 1,
  bytes: 1,
  kb: 1024,
  kib: 1024,
  mb: 1024 ** 2,
  mib: 1024 ** 2,
  gb: 1024 ** 3,
  gib: 1024 ** 3,
  tb: 1024 ** 4,
  tib: 1024 ** 4,
};

const CAM_OR_THEATER_PRINT_RE =
  /\b(?:cam[\s._-]*rip|hd[\s._-]*cam(?:[\s._-]*rip)?|hq[\s._-]*cam|hd[\s._-]*(?:ts|tc)|telesync|telecine|(?:dvd|bd|blu[\s._-]*ray|web)[\s._-]*scr(?:eener)?|screener|work[\s._-]*print|pdvd|pre[\s._-]*dvd(?:[\s._-]*rip)?|pre[\s._-]*release[\s._-]*print|theat(?:er|re)[\s._-]*(?:print|rip|release|recording)|theatrical[\s._-]*(?:print|rip|release)|cinema[\s._-]*(?:print|rip|recording)|dcp|line[\s._-]*audio)\b/i;
const AMBIGUOUS_PRINT_TAG_RE =
  /\b(?:cam|ts|tc|scr|wp)\b(?=[\s._-]*(?:2160p|1440p|1080p|720p|480p|360p|4k|hq|x265|x264|hevc|av1|h\.?265|h\.?264|mkv|mp4|avi|webm))|\b(?:19|20)\d{2}[\s._-]+\b(?:cam|ts|tc|scr|wp)\b|\bs\d{1,2}e\d{1,3}[\s._-]+\b(?:cam|ts|tc|scr|wp)\b/i;
const VIDEO_FILE_EXTENSION_RE = /\.(?:mkv|mp4|avi|mov|wmv|flv|webm|ts)(?=$|[?#\s])/i;
const RELEASE_SOURCE_PATTERNS: Array<[RegExp, string]> = [
  [/\b(?:web[\s._-]*dl|web[\s._-]*download)\b/i, "WEB-DL"],
  [/\bweb[\s._-]*rip\b/i, "WEBRip"],
  [/\b(?:blu[\s._-]*ray|bluray)\b/i, "BluRay"],
  [/\bbdrip\b/i, "BDRip"],
  [/\bbrrip\b/i, "BRRip"],
  [/\bhdrip\b/i, "HDRip"],
  [/\bdvdrip\b/i, "DVDRip"],
  [/\bhdtv\b/i, "HDTV"],
  [/\b(?:cam[\s._-]*rip|hd[\s._-]*cam|hq[\s._-]*cam)\b/i, "CAM"],
  [/\b(?:hd[\s._-]*ts|telesync)\b/i, "HDTS"],
  [/\b(?:hd[\s._-]*tc|telecine)\b/i, "HDTC"],
  [/\b(?:dvd|bd|web)[\s._-]*scr(?:eener)?\b|\bscreener\b/i, "Screener"],
  [/\bdcp\b/i, "DCP"],
];
const DISTRIBUTOR_PATTERNS: Array<[RegExp, string]> = [
  [/\b(?:amzn|amazon)\b/i, "Amazon"],
  [/\b(?:nf|netflix)\b/i, "Netflix"],
  [/\b(?:dsnp|disney)\b/i, "Disney+"],
  [/\b(?:hmax|max)\b/i, "Max"],
  [/\bhulu\b/i, "Hulu"],
  [/\b(?:atvp|appletv)\b/i, "Apple TV+"],
  [/\b(?:pcok|peacock)\b/i, "Peacock"],
  [/\bcrav\b/i, "Crave"],
  [/\bzee5\b/i, "ZEE5"],
  [/\bhotstar\b/i, "Hotstar"],
];

export function parseReportedFileSize(value: string | undefined): number | null {
  if (!value) return null;
  const cleaned = value.trim().replace(/^[*_`]+|[*_`]+$/g, "");
  const match = cleaned.match(/^(\d+(?:\.\d+)?)\s*(bytes?|b|kib|kb|mib|mb|gib|gb|tib|tb)?$/i);
  if (!match) return null;
  const bytes = Math.round(Number(match[1]) * SIZE_UNITS[(match[2] || "").toLowerCase()]);
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null;
}

export function extractReportedFileSize(...values: Array<string | undefined>): number | null {
  for (const value of values) {
    if (!value) continue;
    const match = value.match(/\b\d+(?:\.\d+)?\s*(?:bytes?|b|kib|kb|mib|mb|gib|gb|tib|tb)\b/i);
    const parsed = parseReportedFileSize(match?.[0]);
    if (parsed !== null) return parsed;
  }
  return null;
}

export function isCamOrTheaterPrint(...values: unknown[]): boolean {
  const text = values
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.replace(VIDEO_FILE_EXTENSION_RE, " "))
    .join(" ");
  return CAM_OR_THEATER_PRINT_RE.test(text) || AMBIGUOUS_PRINT_TAG_RE.test(text);
}

export function extractVideoQuality(...values: Array<string | undefined>): string | null {
  for (const value of values) {
    if (!value) continue;
    const match = value.match(/\b(2160p|1440p|1080p|720p|480p|360p|4k|2k)\b/i);
    if (match) {
      const quality = match[1].toLowerCase();
      return quality === "4k" ? "2160p" : quality === "2k" ? "1440p" : quality;
    }
  }
  return null;
}

export function extractReleaseSource(...values: Array<string | undefined>): string | null {
  const text = values.filter((value): value is string => Boolean(value)).join(" ");
  const release = RELEASE_SOURCE_PATTERNS.find(([pattern]) => pattern.test(text))?.[1];
  if (!release) return null;
  const distributor = DISTRIBUTOR_PATTERNS.find(([pattern]) => pattern.test(text))?.[1];
  return distributor ? `${release} - ${distributor}` : release;
}

// Known language tokens that appear in site filenames and page titles.
// Order matters — longer/more-specific first to avoid partial matches.
// Separators in filenames can be dots, hyphens, or spaces.
const SEP = "[.\\- ]";
const LANGUAGE_TOKENS: Array<[RegExp, string]> = [
  [new RegExp(`\\bhindi${SEP}english\\b`, "i"),              "Hindi-English"],
  [new RegExp(`\\bhindi${SEP}tamil${SEP}telugu\\b`, "i"),    "Hindi-Tamil-Telugu"],
  [new RegExp(`\\bhindi${SEP}tamil\\b`, "i"),                "Hindi-Tamil"],
  [new RegExp(`\\bhindi${SEP}telugu\\b`, "i"),               "Hindi-Telugu"],
  [new RegExp(`\\bhindi${SEP}korean\\b`, "i"),               "Hindi-Korean"],
  [new RegExp(`\\bhindi${SEP}dubbed\\b`, "i"),               "Hindi Dubbed"],
  [/\bmulti[.\-\s]?audio\b/i,                                "Multi-Audio"],
  [/\bdual[.\-\s]?audio\b/i,                                 "Dual Audio"],
  [/\bhindi\b/i,                                             "Hindi"],
  [/\benglish\b/i,                                           "English"],
  [/\btamil\b/i,                                             "Tamil"],
  [/\btelugu\b/i,                                            "Telugu"],
  [/\bmalayalam\b/i,                                         "Malayalam"],
  [/\bkannada\b/i,                                           "Kannada"],
  [/\bbengali\b/i,                                           "Bengali"],
  [/\bmarathi\b/i,                                           "Marathi"],
  [/\bpunjabi\b/i,                                           "Punjabi"],
  [/\bkorean\b/i,                                            "Korean"],
  [/\bjapanese\b/i,                                          "Japanese"],
  [/\bchinese\b/i,                                           "Chinese"],
];

const INDIVIDUAL_LANGUAGE_TOKENS: Array<[RegExp, string]> = [
  [/\bhindi\b/i, "Hindi"],
  [/\benglish\b/i, "English"],
  [/\btamil\b/i, "Tamil"],
  [/\btelugu\b/i, "Telugu"],
  [/\bmalayalam\b/i, "Malayalam"],
  [/\bkannada\b/i, "Kannada"],
  [/\bbengali\b/i, "Bengali"],
  [/\bmarathi\b/i, "Marathi"],
  [/\bpunjabi\b/i, "Punjabi"],
  [/\bkorean\b/i, "Korean"],
  [/\bjapanese\b/i, "Japanese"],
  [/\bchinese\b/i, "Chinese"],
];

function scanLanguageTokens(text: string): string | null {
  for (const [pattern, label] of LANGUAGE_TOKENS) {
    if (pattern.test(text)) return label;
  }
  return null;
}

/**
 * Extract the primary audio language from a site filename or page title.
 *
 * Checks bracketed/braced tags first ("[Hindi-English]", "{Hindi-English}"),
 * normalising the inner text through LANGUAGE_TOKENS. Then falls back to a
 * token scan on the full value (e.g. "Movie.Title.1080p.Hindi.WEB-DL").
 *
 * Pass multiple strings in priority order — first match wins.
 */
export function extractLanguage(...values: Array<string | undefined>): string | null {
  for (const value of values) {
    if (!value) continue;

    // 1. Bracketed / braced tag: [Hindi-English], {Hindi-English}, [Hindi DD5.1-English]
    const bracketMatches = value.match(/[{\[]([^}\]]+)[}\]]/g);
    if (bracketMatches) {
      for (const bracketMatch of bracketMatches) {
        const inner = bracketMatch.slice(1, -1).trim();
        // Skip pure numbers and resolution tokens
        if (/^\d+$/.test(inner) || /^(hd|fhd|uhd|4k|2160p|1080p|720p|480p)$/i.test(inner)) continue;
        // Strip codec/audio tokens (DDP5.1, DD2.0, x264, AAC, etc.) from the inner text
        // so "[Hindi DD5.1-English]" normalises to "Hindi-English" before token scanning.
        const stripped = inner
          .replace(/\b(?:dd(?:p?)[\s.]?\d+(?:\.\d+)?|dts(?:[\s._-]?hd)?|aac[\s.]?\d*(?:\.\d+)?|ac3|eac3|atmos|truehd|opus)\b/gi, "")
          .replace(/\b(?:x264|x265|hevc|avc|h\.?264|h\.?265|av1|xvid)\b/gi, "")
          .replace(/\b(?:2160p|1080p|720p|480p|360p|4k|hdr|sdr|hd)\b/gi, "")
          .replace(/\b(?:web[\s._-]?dl|webrip|bluray|bdrip|dvdrip|hdrip|hdcam)\b/gi, "")
          .replace(/[-.\s]+/g, "-")  // normalize remaining separators
          .replace(/^-+|-+$/g, "")   // trim leading/trailing dashes
          .trim();
        if (stripped.length < 2) continue;
        // Run the stripped text through LANGUAGE_TOKENS to normalize
        const tokenMatch = scanLanguageTokens(stripped);
        if (tokenMatch) return tokenMatch;
        // Also try the original inner text
        const rawTokenMatch = scanLanguageTokens(inner);
        if (rawTokenMatch) return rawTokenMatch;
        // Only return raw inner if it looks like a pure language name (no digits)
        if (!/\d/.test(inner)) return inner;
      }

    }

    // 2. Token scan on the full value
    const tokenMatch = scanLanguageTokens(value);
    if (tokenMatch) return tokenMatch;
  }
  return null;
}

export function extractLanguages(...values: Array<string | undefined>): string[] {
  const languages: string[] = [];
  for (const value of values) {
    if (!value) continue;
    for (const [pattern, label] of INDIVIDUAL_LANGUAGE_TOKENS) {
      if (pattern.test(value) && !languages.includes(label)) languages.push(label);
    }
  }
  return languages;
}

export function sameVideoQuality(
  left: { resolution?: unknown; quality?: unknown; originalFilename?: unknown },
  right: { resolution?: unknown; quality?: unknown; originalFilename?: unknown },
): boolean {
  const qualityOf = (source: typeof left) => extractVideoQuality(
    typeof source.resolution === "string" ? source.resolution : undefined,
    typeof source.quality === "string" ? source.quality : undefined,
    typeof source.originalFilename === "string" ? source.originalFilename : undefined,
  );
  return qualityOf(left) === qualityOf(right);
}

export interface VideoQualityLink {
  quality?: string;
  name?: string;
  fileName?: string;
}

export function rankVideoQualityLinks<T extends VideoQualityLink>(
  targetQuality: string | null,
  links: readonly T[],
): T[] {
  const quality = targetQuality ? extractVideoQuality(targetQuality) : null;
  return links
    .map((link) => ({
      link,
      quality: extractVideoQuality(link.quality, link.name, link.fileName),
    }))
    .filter((item) => !quality || !item.quality || item.quality === quality)
    .sort((left, right) => Number(right.quality === quality) - Number(left.quality === quality))
    .map((item) => item.link);
}

export function extractVideoContainer(...values: Array<string | undefined>): string | null {
  for (const value of values) {
    const extension = value?.match(/\.([a-z0-9]{2,5})(?:$|[?#\s])/i)?.[1];
    if (extension) return extension.toLowerCase();
  }
  return null;
}
