export const TITLE_KEYWORDS = [
  "head of talent acquisition",
  "head of talent",
  "vp talent acquisition",
  "vp, talent acquisition",
  "vp of talent acquisition",
  "svp talent acquisition",
  "svp, talent acquisition",
  "svp of talent acquisition",
  "vice president, talent acquisition",
  "vice president talent acquisition",
  "director of talent acquisition",
  "director, talent acquisition",
  "talent acquisition director",
  "global head of talent",
  "global head, talent",
  "head of recruiting",
  "vp recruiting",
  "vp, recruiting",
  "vp of recruiting",
  "director of recruiting",
  "director, recruiting",
  "recruiting director",
  "senior recruiting manager",
  "senior manager, recruiting",
  "senior manager recruiting",
  "head of global talent",
  "chief talent officer",
] as const;

export const EXCLUDE_KEYWORDS = [
  "recruiter i",
  "recruiter ii",
  "junior",
  "associate recruiter",
  "sourcer",
  "intern",
  "creative talent",
  "talent agent",
] as const;

export { locationMatches } from "./location-preferences";

export function titleMatches(title: string): boolean {
  const normalized = title.toLowerCase();
  if (EXCLUDE_KEYWORDS.some((keyword) => normalized.includes(keyword))) {
    return false;
  }
  return TITLE_KEYWORDS.some((keyword) => normalized.includes(keyword));
}
