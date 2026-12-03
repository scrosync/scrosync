import type { z } from 'zod';
import { SchemaDriftError } from './errors';

/** Validates a provider response; on mismatch throws with the paths and a value-free shape for the debug export. */
export function validate<T>(schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data);
  if (parsed.success) return parsed.data;
  throw new SchemaDriftError(
    parsed.error.issues.map((i) => ({ path: i.path.map(String).join('.') || '(root)', message: i.message })),
    shape(data),
  );
}

/** Structure without content: {"items":[{"title":"string","watched":"number"}]}. Arrays keep their first element only. */
export function shape(value: unknown, depth = 0): unknown {
  if (depth > 8) return '…';
  if (Array.isArray(value)) return value.length ? [shape(value[0], depth + 1)] : [];
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shape(v, depth + 1)]));
  }
  return value === null ? 'null' : typeof value;
}
