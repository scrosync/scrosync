import * as z from 'zod';
import raw from './provider-config.json';

export const RuleSchema = z.object({
  method: z.enum(['GET', 'POST']),
  path: z.string(),
  /** POST only: a GraphQL endpoint. The body must hold a query (never a mutation). */
  graphql: z.boolean().optional(),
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
  startUrl: z.url({ protocol: /^https$/ }),
  loginUrl: z.url({ protocol: /^https$/ }),
});
export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;

export const PROVIDERS: Record<string, ProviderConfig> = z.record(z.string(), ProviderConfigSchema).parse(raw.providers);
