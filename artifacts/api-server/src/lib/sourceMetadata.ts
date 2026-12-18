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

export function parseReportedFileSize(value: string | undefined): number | null {
  if (!value) return null;
  const cleaned = value.trim().replace(/^[*_`]+|[*_`]+$/g, "");
  const match = cleaned.match(/^(\d+(?:\.\d+)?)\s*(bytes?|b|kib|kb|mib|mb|gib|gb|tib|tb)?$/i);
  if (!match) return null;
  const bytes = Math.round(Number(match[1]) * SIZE_UNITS[(match[2] || "").toLowerCase()]);
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null;
}

export function extractVideoQuality(...values: Array<string | undefined>): string | null {
  for (const value of values) {
    if (!value) continue;
    const match = value.match(/\b(2160p|1440p|1080p|720p|480p|360p|4k)\b/i);
    if (match) return match[1].toLowerCase() === "4k" ? "2160p" : match[1].toLowerCase();
  }
  return null;
}

export function extractVideoContainer(...values: Array<string | undefined>): string | null {
  for (const value of values) {
    const extension = value?.match(/\.([a-z0-9]{2,5})(?:$|[?#\s])/i)?.[1];
    if (extension) return extension.toLowerCase();
  }
  return null;
}
