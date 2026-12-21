import { z } from 'zod';

export const BillingStatusSchema = z.object({
  hosted: z.boolean(),
  hasAccess: z.boolean(),
  state: z.string(),
  plan: z.enum(['monthly', 'annual', 'lifetime']).nullish(),
  provider: z.enum(['DODO', 'APPLE', 'GOOGLE']).nullish(),
  trialEndsAt: z.string().nullish(),
  currentPeriodEnd: z.string().nullish(),
  cancelAtPeriodEnd: z.boolean(),
  canManageBilling: z.boolean(),
  lifetime: z.boolean(),
});
export type BillingStatus = z.infer<typeof BillingStatusSchema>;

export const BillingRedirectSchema = z.object({ url: z.string() });
export type BillingRedirect = z.infer<typeof BillingRedirectSchema>;

export type BillingPlan = 'monthly' | 'annual' | 'lifetime';
