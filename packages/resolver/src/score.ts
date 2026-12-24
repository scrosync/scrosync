/** Spec §7: normalized title 0.50 + release year within ±1 0.30 + media type 0.20. */
export const WEIGHTS = { title: 0.5, year: 0.3, type: 0.2 };
export const AUTO_ACCEPT = 0.85;
export const REVIEW = 0.6;
/** TMDB title languages tried in order; regional Indian titles often only match in their own locale. */
export const LANGUAGES = ['en-US', 'en-IN', 'hi-IN', 'kn-IN', 'ta-IN'] as const;

export function normalize(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/^(the|a|an) /, '')
    .trim();
}

const NUMBERS = [['i', 'one'], ['ii', 'two'], ['iii', 'three'], ['iv', 'four'], ['v', 'five'], ['vi', 'six'], ['vii', 'seven'], ['viii', 'eight'], ['ix', 'nine'], ['x', 'ten']];

/** The numbers in a title, which tell the parts of a series apart: "Part Two", "II" and "2" are the same. */
export function titleNumbers(title: string): string {
  const words = normalize(title).split(' ');
  return words
    .map((w, i) => {
      if (/^\d+$/.test(w)) return String(Number(w));
      const n = NUMBERS.findIndex((names) => names.includes(w)) + 1;
      // A single letter is a number only at the end: "Rocky V", not "V for Vendetta".
      return n && (w.length > 1 || i === words.length - 1) ? String(n) : '';
    })
    .filter(Boolean)
    .join(' ');
}

/** 1 for equal normalized titles, else the Dice coefficient of character bigrams. */
export function titleSimilarity(a: string, b: string): number {
  const x = normalize(a);
  const y = normalize(b);
  if (x === y) return 1;
  if (x.length < 2 || y.length < 2) return 0;
  const grams = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) ?? 0) + 1);
    return m;
  };
  const gx = grams(x);
  let overlap = 0;
  for (const [g, n] of grams(y)) overlap += Math.min(n, gx.get(g) ?? 0);
  return (2 * overlap) / (x.length - 1 + (y.length - 1));
}

export interface Scored {
  title: string;
  originalTitle?: string | null;
  year: number | null;
  mediaType: 'movie' | 'series';
}

/**
 * Weighted match score in [0, 1]. Without a year on the provider side (Netflix, rails) the year weight is dropped and
 * the rest renormalised, so an exact title + type match can still auto-accept; ambiguity is handled by the caller.
 */
export function score(query: { title: string; year?: number | null; mediaType: 'movie' | 'series' }, hit: Scored): number {
  const t = Math.max(titleSimilarity(query.title, hit.title), hit.originalTitle ? titleSimilarity(query.title, hit.originalTitle) : 0);
  const type = query.mediaType === hit.mediaType ? 1 : 0;
  if (query.year == null) return (WEIGHTS.title * t + WEIGHTS.type * type) / (WEIGHTS.title + WEIGHTS.type);
  const year = hit.year != null && Math.abs(hit.year - query.year) <= 1 ? 1 : 0;
  return WEIGHTS.title * t + WEIGHTS.year * year + WEIGHTS.type * type;
}
