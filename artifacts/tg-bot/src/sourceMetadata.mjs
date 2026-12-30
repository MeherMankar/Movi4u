const SIZE_UNITS = {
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

export function parseReportedFileSize(value) {
  if (!value) return null;
  const cleaned = String(value).trim().replace(/^[*_`]+|[*_`]+$/g, "");
  const match = cleaned.match(/^(\d+(?:\.\d+)?)\s*(bytes?|b|kib|kb|mib|mb|gib|gb|tib|tb)?$/i);
  if (!match) return null;
  const bytes = Math.round(Number(match[1]) * SIZE_UNITS[(match[2] || "").toLowerCase()]);
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null;
}

export function isCamOrTheaterPrint(...values) {
  const text = values
    .filter((value) => typeof value === "string")
    .map((value) => value.replace(VIDEO_FILE_EXTENSION_RE, " "))
    .join(" ");
  return CAM_OR_THEATER_PRINT_RE.test(text) || AMBIGUOUS_PRINT_TAG_RE.test(text);
}

export function extractVideoQuality(...values) {
  for (const value of values) {
    const match = String(value || "").match(/\b(2160p|1440p|1080p|720p|480p|360p|4k|2k)\b/i);
    if (match) {
      const quality = match[1].toLowerCase();
      return quality === "4k" ? "2160p" : quality === "2k" ? "1440p" : quality;
    }
  }
  return null;
}

export function extractVideoContainer(...values) {
  for (const value of values) {
    const extension = String(value || "").match(/\.([a-z0-9]{2,5})(?:$|[?#\s])/i)?.[1];
    if (extension) return extension.toLowerCase();
  }
  return null;
}
