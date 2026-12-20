const STRONG_PRINT_RE =
  /\b(?:cam[\s._-]*rip|hd[\s._-]*cam(?:[\s._-]*rip)?|hq[\s._-]*cam|hd[\s._-]*(?:ts|tc)|telesync|telecine|(?:dvd|bd|blu[\s._-]*ray|web)[\s._-]*scr(?:eener)?|screener|work[\s._-]*print|pdvd|pre[\s._-]*dvd(?:[\s._-]*rip)?|pre[\s._-]*release[\s._-]*print|theatrical[\s._-]*(?:print|rip|release)|cinema[\s._-]*(?:print|rip|recording)|dcp|line[\s._-]*audio)\b/i;
const AMBIGUOUS_PRINT_RE =
  /\b(?:cam|ts|tc|scr|wp)\b(?=[\s._-]*(?:2160p|1440p|1080p|720p|480p|360p|4k|hq|x265|x264|hevc|av1|h\.?265|h\.?264|mkv|mp4|avi|webm))|\b(?:19|20)\d{2}[\s._-]+\b(?:cam|ts|tc|scr|wp)\b|\bs\d{1,2}e\d{1,3}[\s._-]+\b(?:cam|ts|tc|scr|wp)\b/i;

export interface TheaterPrintAssessmentInput {
  filename?: string;
  theatricalDate?: string | null;
  ottReleaseDate?: string | null;
  now?: Date;
}

export interface TheaterPrintAssessment {
  score: number;
  strongKeywordMatch: boolean;
  ambiguousKeywordMatch: boolean;
  ottBeforeOrNearTheatrical: boolean;
  ottTheatricalGapDays: number | null;
  keywordFlag: boolean;
  ottTimingFlag: boolean;
  theatricalTimingFlag: boolean;
  flaggedCount: number;
  action: "allow" | "review" | "reject";
}

function validDate(value?: string | null): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}/.test(value)) return null;
  const date = new Date(`${value.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function assessTheaterPrint(input: TheaterPrintAssessmentInput): TheaterPrintAssessment {
  const text = String(input.filename || "");
  const strongKeywordMatch = STRONG_PRINT_RE.test(text);
  const ambiguousKeywordMatch = !strongKeywordMatch && AMBIGUOUS_PRINT_RE.test(text);
  const theatrical = validDate(input.theatricalDate);
  const ott = validDate(input.ottReleaseDate);
  const now = input.now ?? new Date();

  let score = 0;
  if (strongKeywordMatch) score += 70;
  if (ambiguousKeywordMatch) score += 25;

  let gapDays: number | null = null;
  let ottBeforeOrNearTheatrical = false;
  if (theatrical && ott) {
    gapDays = Math.round((ott.getTime() - theatrical.getTime()) / 86_400_000);
    if (gapDays >= 30) score += 15;
  }
  const ottTimingFlag = Boolean(ott && ott.getTime() > now.getTime());
  if (ottTimingFlag) {
    ottBeforeOrNearTheatrical = true;
    score += 15;
  }
  if (theatrical && ott && ott.getTime() >= theatrical.getTime() &&
      ott.getTime() - theatrical.getTime() <= 45 * 86_400_000) {
    ottBeforeOrNearTheatrical = true;
    score += 10;
  }

  const theatricalTimingFlag = Boolean(
    theatrical &&
    now.getTime() >= theatrical.getTime() &&
    now.getTime() - theatrical.getTime() <= 365 * 86_400_000,
  );
  const keywordFlag = strongKeywordMatch || ambiguousKeywordMatch;
  const flaggedCount = [keywordFlag, ottTimingFlag, theatricalTimingFlag].filter(Boolean).length;
  const action: TheaterPrintAssessment["action"] =
    strongKeywordMatch || flaggedCount >= 2 ? "reject" : score >= 50 ? "review" : "allow";

  return {
    score: Math.min(100, score),
    strongKeywordMatch,
    ambiguousKeywordMatch,
    ottBeforeOrNearTheatrical,
    ottTheatricalGapDays: gapDays,
    keywordFlag,
    ottTimingFlag,
    theatricalTimingFlag,
    flaggedCount,
    action,
  };
}
