export interface ImdbKitCandidate {
  title: string;
  year: number | null;
  type: "movie" | "tv" | null;
  imdbId: string | null;
  score: number;
}

export function isImdbKitEnabled(value?: string): boolean;

export function searchImdbKitCandidates(
  query: string,
  options?: { isSeries?: boolean; enabled?: boolean },
): Promise<ImdbKitCandidate[]>;
