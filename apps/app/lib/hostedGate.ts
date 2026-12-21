export const HOSTED_GATE_ALLOWED_PATHS = new Set(['/login', '/settings', '/billing', '/setup', '/connect-tmdb']);

export type HostedGateAction = 'allow' | 'wait' | 'connect' | 'home';

/** Decides whether the hosted BYOK gate allows, waits for the key check, redirects to token entry, or leaves the token screen. */
export function hostedGateAction(input: {
  signedIn: boolean;
  hosted: string | null | undefined;
  hasToken: boolean | null;
  pathname: string;
}): HostedGateAction {
  if (!input.signedIn || input.hosted !== '1') return 'allow';
  if (input.hasToken == null) return 'wait';
  if (input.hasToken) return input.pathname === '/connect-tmdb' ? 'home' : 'allow';
  return HOSTED_GATE_ALLOWED_PATHS.has(input.pathname) ? 'allow' : 'connect';
}
