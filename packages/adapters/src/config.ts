import * as z from 'zod';
import raw from './provider-config.json';

export const RuleSchema = z.object({
  method: z.enum(['GET', 'POST']),
  path: z.string(),
  /** POST only: a GraphQL endpoint. The body must hold a query (never a mutation). */
  graphql: z.boolean().optional(),
  /** Persisted GraphQL (no query text to inspect): only these operationNames may be sent. */
  operations: z.array(z.string()).min(1).optional(),
  /** Exempts this one rule from the global auth/account deny-list; the string is the justification. */
  sensitive: z.string().min(10).optional(),
});
export type Rule = z.infer<typeof RuleSchema>;

export const ProviderConfigSchema = z.object({
  name: z.string(),
  tier: z.union([z.literal(1), z.literal(2)]),
  verified: z.boolean(),
  hosts: z.array(z.string()).min(1),
  allow: z.array(RuleSchema),
  excludeKinds: z.array(z.enum(['live', 'sport', 'clip'])).optional(),
  /** Mutable request paths with {placeholders}; see endpoint(). */
  endpoints: z.record(z.string(), z.string().startsWith('{').or(z.string().startsWith('/'))).optional(),
  /** Dotted path of the active profile id in the page's globals (Tier 2 and generic adapters). */
  profile: z.string().optional(),
  /** Dotted page-global path of the provider's own public web client id (Crunchyroll's token call). */
  clientAuth: z.string().optional(),
  startUrl: z.url({ protocol: /^https$/ }),
  loginUrl: z.url({ protocol: /^https$/ }),
});
export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;

export const PROVIDERS: Record<string, ProviderConfig> = z.record(z.string(), ProviderConfigSchema).parse(raw.providers);

/** A provider's configured path with {placeholders} filled in (values URL-encoded). */
export function endpoint(provider: string, name: string, vars: Record<string, string> = {}): string {
  const path = PROVIDERS[provider]?.endpoints?.[name];
  if (!path) throw new Error(`${provider} has no "${name}" endpoint configured`);
  return path.replace(/\{(\w+)\}/g, (_, k: string) => (k === 'prefix' ? (vars[k] ?? '') : encodeURIComponent(vars[k] ?? '')));
}

/** Reads a dotted path (e.g. "a.b.c") from the page's globals; null if any step is missing or not a string/number. */
export function pageValue(path: string | undefined): string | null {
  if (!path) return null;
  let v: unknown = globalThis;
  for (const k of path.split('.')) v = v != null && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined;
  return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : null;
}

/** A cookie of the page itself, read in-page only to build a header for that same site (never sent anywhere else). */
export function pageCookie(name: string): string | null {
  for (const c of ((globalThis as { document?: { cookie?: string } }).document?.cookie ?? '').split('; ')) {
    const i = c.indexOf('=');
    if (i > 0 && c.slice(0, i) === name) return decodeURIComponent(c.slice(i + 1));
  }
  return null;
}
