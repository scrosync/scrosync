const dev = process.env.NODE_ENV === 'development';
const url = (value: string | undefined, local?: string) => value?.replace(/\/+$/, '') || (dev && local) || null;

// next.config.mjs stops a production build when the first five are missing, so they are never empty on a live site.
export const SITE_URL = url(process.env.NEXT_PUBLIC_SITE_URL, 'http://localhost:3000') ?? '';
export const DOCS_URL = url(process.env.NEXT_PUBLIC_DOCS_URL, 'http://localhost:3001/docs') ?? '';
const APP_URL = url(process.env.NEXT_PUBLIC_APP_URL, 'http://localhost:8081') ?? '';
/** Who runs the hosted service, for the privacy policy and the terms. */
export const LEGAL_NAME = process.env.NEXT_PUBLIC_LEGAL_NAME ?? '';
export const CONTACT_EMAIL = process.env.NEXT_PUBLIC_CONTACT_EMAIL ?? '';
/** Company that sends the hosted service's password reset emails, named in the privacy policy. */
export const EMAIL_PROVIDER = process.env.NEXT_PUBLIC_EMAIL_PROVIDER || 'Our email provider';

/** Creates the account, which starts the 7-day trial. */
export const TRIAL_URL = `${APP_URL}/login`;
export const SELF_HOST_DOCS_URL = `${DOCS_URL}/self-hosting`;

// Links that use these are left out until the pages exist.
export const GITHUB_URL = url(process.env.NEXT_PUBLIC_GITHUB_URL);
export const SPONSORS_URL = url(process.env.NEXT_PUBLIC_GITHUB_SPONSORS_URL);

/** Hosted prices on the web. Change them together with the Dodo Payments products. */
export const PRICES = {
  monthly: { usd: '$1.50', inr: '₹149' },
  annual: { usd: '$10', inr: '₹899' },
  lifetime: { usd: '$59', inr: '₹4,999' },
} as const;
