export type SubtitleFormat = "vtt" | "srt";

function escapeText(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function normalizeTimestamp(value: string) {
  const parts = value.trim().replace(",", ".").split(":");
  if (parts.length === 2) return `00:${parts[0].padStart(2, "0")}:${parts[1].padStart(6, "0")}`;
  if (parts.length === 3) return `${parts[0].padStart(2, "0")}:${parts[1].padStart(2, "0")}:${parts[2].padStart(6, "0")}`;
  return null;
}

export function convertSrtToVtt(input: string) {
  if (typeof input !== "string" || input.length > 100_000) throw new Error("Invalid subtitle input.");
  const normalized = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
  if (!normalized || /<(?:script|iframe|object|embed)\b/i.test(normalized)) throw new Error("Invalid subtitle input.");
  const blocks = normalized.split(/\n{2,}/);
  const cues: string[] = [];
  for (const block of blocks) {
    const lines = block.split("\n").map((line) => line.trim()).filter(Boolean);
    if (!lines.length) continue;
    if (/^\d+$/.test(lines[0])) lines.shift();
    const timingIndex = lines.findIndex((line) => /\d{1,2}:?\d{0,2}:?\d{2}[,.]\d{3}\s*-->\s*\d{1,2}:?\d{0,2}:?\d{2}[,.]\d{3}/.test(line));
    if (timingIndex < 0) throw new Error("Invalid SRT timing.");
    const timing = lines[timingIndex];
    const match = timing.match(/^(\S+)\s*-->\s*(\S+)/);
    if (!match) throw new Error("Invalid SRT timing.");
    const start = normalizeTimestamp(match[1]);
    const end = normalizeTimestamp(match[2]);
    if (!start || !end) throw new Error("Invalid SRT timing.");
    const text = lines.slice(timingIndex + 1).join("\n");
    if (!text) throw new Error("Invalid SRT cue.");
    cues.push(`${start} --> ${end}\n${escapeText(text)}`);
  }
  if (!cues.length) throw new Error("Invalid subtitle input.");
  return `WEBVTT\n\n${cues.join("\n\n")}\n`;
}

export function validateVtt(input: string) {
  if (typeof input !== "string" || input.length > 100_000) throw new Error("Invalid subtitle input.");
  const normalized = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!/^WEBVTT(?:[ \t].*)?\n/.test(normalized) || /<(?:script|iframe|object|embed)\b/i.test(normalized)) {
    throw new Error("Invalid WebVTT input.");
  }
  return normalized;
}
