import { z } from 'zod';

/**
 * Smart list rules, stored as JSON in custom_lists.smart_filter_json. Example ("unwatched, <= 105 min, sci-fi"):
 *   {"all":[{"field":"status","op":"neq","value":"completed"},
 *           {"field":"runtime","op":"lte","value":105},
 *           {"field":"genres","op":"contains","value":"Science Fiction"}]}
 */
export const RuleSchema = z.object({
  field: z.enum(['status', 'mediaType', 'runtime', 'genres', 'rating', 'year', 'title']),
  op: z.enum(['eq', 'neq', 'lt', 'lte', 'gt', 'gte', 'in', 'contains']),
  value: z.union([z.string(), z.number(), z.array(z.union([z.string(), z.number()]))]),
});
export const SmartFilterSchema = z.object({
  all: z.array(RuleSchema).optional(),
  any: z.array(RuleSchema).optional(),
});
export type Rule = z.infer<typeof RuleSchema>;
export type SmartFilter = z.infer<typeof SmartFilterSchema>;

export interface SmartItem {
  key: string;
  title?: string | null;
  status?: string | null;
  mediaType?: string | null;
  runtime?: number | null;
  genres?: string[];
  rating?: number | null;
  year?: number | null;
}

function test(item: SmartItem, r: Rule): boolean {
  const v = item[r.field];
  const norm = (x: unknown) => (typeof x === 'string' ? x.toLowerCase() : x);
  switch (r.op) {
    case 'eq':
      return norm(v ?? null) === norm(r.value);
    case 'neq':
      return norm(v ?? null) !== norm(r.value);
    case 'lt':
      return typeof v === 'number' && v < Number(r.value);
    case 'lte':
      return typeof v === 'number' && v <= Number(r.value);
    case 'gt':
      return typeof v === 'number' && v > Number(r.value);
    case 'gte':
      return typeof v === 'number' && v >= Number(r.value);
    case 'in':
      return Array.isArray(r.value) && r.value.map(norm).includes(norm(v ?? null));
    case 'contains':
      if (Array.isArray(v)) return v.some((x) => norm(x) === norm(r.value));
      return typeof v === 'string' && v.toLowerCase().includes(String(r.value).toLowerCase());
  }
}

export function matchesFilter(item: SmartItem, f: SmartFilter): boolean {
  const all = f.all ?? [];
  const any = f.any ?? [];
  return all.every((r) => test(item, r)) && (any.length === 0 || any.some((r) => test(item, r)));
}

/** Parses stored JSON; null if it is not a valid filter (a broken filter shows nothing rather than everything). */
export function parseSmartFilter(json: string | null | undefined): SmartFilter | null {
  if (!json) return null;
  try {
    const parsed = SmartFilterSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
