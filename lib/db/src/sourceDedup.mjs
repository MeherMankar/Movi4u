const QUALITY_RE = /\b(2160p|1440p|1080p|720p|480p|360p|4k)\b/i;
const HEVC_RE = /\b(?:x265|h\.?265|hevc)\b/i;
const AVC_RE = /\b(?:x264|h\.?264|avc)\b/i;
const AV1_RE = /\bav1\b/i;
const EPISODE_RE = /\bS0*(\d{1,2})[\s._-]*E0*(\d{1,3})\b/i;
const X_EPISODE_RE = /\b(\d{1,2})x(\d{1,3})\b/i;
const SEASON_EPISODE_RE = /\bseason[\s._-]*0*(\d{1,2})\D+episode[\s._-]*0*(\d{1,3})\b/i;
const PART_RE = /\b(?:part|pt|cd|disc|disk)[\s._-]*0*(\d{1,2})\b/i;

function normalizeQuality(...values) {
  for (const value of values) {
    const match = String(value ?? "").match(QUALITY_RE);
    if (match) return match[1].toLowerCase() === "4k" ? "2160p" : match[1].toLowerCase();
  }
  return null;
}

function normalizeLanguage(value) {
  const normalized = String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean).sort().join(" ");
  return normalized || null;
}

function normalizeCodec(...values) {
  const text = values.map((value) => String(value ?? "")).join(" ");
  if (HEVC_RE.test(text)) return "hevc";
  if (AVC_RE.test(text)) return "avc";
  if (AV1_RE.test(text)) return "av1";
  return null;
}

function numericValue(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function getReleaseIdentity(source) {
  let season = numericValue(source.season);
  let episode = numericValue(source.episode);
  const text = `${source.originalFilename ?? ""} ${source.label ?? ""}`;

  if (season === null || episode === null) {
    const match = text.match(EPISODE_RE) ?? text.match(X_EPISODE_RE) ?? text.match(SEASON_EPISODE_RE);
    if (match) {
      season = Number(match[1]);
      episode = Number(match[2]);
    }
  }

  const parsedPart = numericValue(source.part);
  const part = parsedPart ?? (Number(text.match(PART_RE)?.[1]) || null);
  return {
    season: season !== null && season > 0 ? season : null,
    episode: episode !== null && episode > 0 ? episode : null,
    part: part !== null && part > 0 ? part : null,
  };
}

export function matchesEquivalentSource(existing, candidate) {
  if (!existing || !candidate) return false;
  if (String(existing.mediaId ?? "") !== String(candidate.mediaId ?? "")) return false;
  if (String(existing.provider ?? "") !== String(candidate.provider ?? "")) return false;

  const candidateSize = numericValue(candidate.fileSize);
  if (candidateSize === null || candidateSize === 0 || numericValue(existing.fileSize) !== candidateSize) return false;

  const candidateQuality = normalizeQuality(
    candidate.quality,
    candidate.resolution,
    candidate.qualityLabel,
    candidate.label,
    candidate.originalFilename,
  );
  const existingQuality = normalizeQuality(
    existing.quality,
    existing.resolution,
    existing.qualityLabel,
    existing.label,
    existing.originalFilename,
  );
  if (!candidateQuality || candidateQuality !== existingQuality) return false;
  const existingLanguage = normalizeLanguage(existing.language);
  const candidateLanguage = normalizeLanguage(candidate.language);
  if (existingLanguage && candidateLanguage && existingLanguage !== candidateLanguage) return false;
  const existingCodec = normalizeCodec(existing.codec, existing.quality, existing.label, existing.originalFilename);
  const candidateCodec = normalizeCodec(candidate.codec, candidate.quality, candidate.label, candidate.originalFilename);
  if (existingCodec && candidateCodec && existingCodec !== candidateCodec) return false;

  const existingRelease = getReleaseIdentity(existing);
  const candidateRelease = getReleaseIdentity(candidate);
  if (candidate.isSeries) {
    return candidateRelease.season !== null &&
      candidateRelease.episode !== null &&
      existingRelease.season === candidateRelease.season &&
      existingRelease.episode === candidateRelease.episode &&
      existingRelease.part === candidateRelease.part;
  }

  return existingRelease.part === candidateRelease.part;
}
