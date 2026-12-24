import type { ProviderConfig } from './config';
import { BudgetExhausted, ProviderResponseError, SecurityViolationError } from './errors';

/** Never reachable, whatever the provider config says (spec §8C.1). */
const DENY = [/\/log(in|out)\b/i, /\/sign(in|out|up)\b/i, /\/o?auth\b/i, /\/accounts?\b/i, /\/billing\b/i, /\/payments?\b/i, /\/profiles?\/(edit|manage|switch|delete)\b/i, /\/subscriptions?\b/i];
const DRM = [/licen[cs]e/i, /widevine/i, /playready/i, /fairplay/i, /\/drm\b/i];
/** Invariant 6: the page's own browser headers go out untouched. */
const FORBIDDEN_HEADERS = /^(user-agent|cookie|origin|referer|host|connection|content-length|sec-.*|x-forwarded-.*)$/i;
const WAF_MARKERS = /captcha|cf-chl|challenge-platform|perimeterx|px-captcha|access denied|request blocked|incapsula|datadome|akamai/i;

export interface Budget {
  /** Called before every request: throws BudgetExhausted past the limit, sleeps between requests. */
  take(): Promise<void>;
}

/**
 * The only fetch adapters get. In-origin (credentials: 'include', invariant 3), read-only allowlist, request budget,
 * zero retries, and every non-JSON-200 answer turned into a ProviderResponseError for the circuit breaker.
 */
export function guardedFetch(config: ProviderConfig, budget: Budget, base: string, fetchImpl: typeof fetch) {
  return async (input: string, init: { method?: 'GET' | 'POST'; body?: string; headers?: Record<string, string> } = {}): Promise<unknown> => {
    const url = new URL(input, base);
    const method = init.method ?? 'GET';
    check(config, url, method, init);
    await budget.take();
    const res = await fetchImpl(url.toString(), { method, credentials: 'include', redirect: 'follow', ...(init.body != null ? { body: init.body } : {}), ...(init.headers ? { headers: init.headers } : {}) });
    const type = res.headers.get('content-type') ?? '';
    if (res.status === 401) throw new ProviderResponseError('unauthorized', 401);
    if (res.status === 429) throw new ProviderResponseError('rate_limited', 429, retryAfter(res.headers.get('retry-after')));
    if (res.status === 403 || res.headers.get('cf-mitigated') === 'challenge') throw new ProviderResponseError('waf', res.status);
    if (res.status >= 500 && res.status <= 504) throw new ProviderResponseError('server_error', res.status);
    if (res.status !== 200) throw new ProviderResponseError('unexpected_status', res.status);
    if (res.redirected && DENY.some((r) => r.test(new URL(res.url).pathname))) throw new ProviderResponseError('html', 200);
    if (!type.includes('json')) {
      const text = await res.text();
      throw new ProviderResponseError(WAF_MARKERS.test(text) ? 'waf' : 'html', 200);
    }
    return res.json();
  };
}

export function check(config: ProviderConfig, url: URL, method: string, init: { body?: string; headers?: Record<string, string> }): void {
  if (url.protocol !== 'https:') throw new SecurityViolationError(`not https: ${url.origin}`);
  if (!config.hosts.includes(url.hostname)) throw new SecurityViolationError(`host not allowlisted: ${url.hostname}`);
  if (DRM.some((r) => r.test(url.pathname))) throw new SecurityViolationError(`DRM endpoint: ${url.pathname}`);
  const rule = config.allow.find((r) => r.method === method && new RegExp(r.path).test(url.pathname));
  if (!rule) throw new SecurityViolationError(`${method} ${url.pathname} not allowlisted`);
  if (!rule.sensitive && DENY.some((r) => r.test(url.pathname))) throw new SecurityViolationError(`auth/account endpoint: ${url.pathname}`);
  for (const name of Object.keys(init.headers ?? {})) {
    if (FORBIDDEN_HEADERS.test(name)) throw new SecurityViolationError(`header may not be overridden: ${name}`);
  }
  if (method === 'POST' && rule.graphql && isMutation(init.body)) throw new SecurityViolationError('GraphQL mutation');
  if (rule.operations && !operationsAllowed(init.body, rule.operations)) throw new SecurityViolationError('GraphQL operation not allowlisted');
  if (method === 'POST' && !rule.graphql && !rule.sensitive) throw new SecurityViolationError('POST outside a read-only GraphQL rule');
}

/** True unless the body is clearly one or more GraphQL queries. Persisted queries without text are judged by config. */
function isMutation(body: string | undefined): boolean {
  if (!body) return true;
  try {
    const parsed: unknown = JSON.parse(body);
    const ops = Array.isArray(parsed) ? parsed : [parsed];
    return ops.some((op) => {
      const query = (op as { query?: unknown })?.query;
      if (typeof query !== 'string') return false;
      if (query.includes('"""')) return true; // no adapter needs block strings, and they can hide the rest from the scan below
      // The word starts a mutation wherever it stands outside all braces. Strings and comments can hold braces of their own.
      let depth = 0;
      for (const [token] of query.replace(/"(?:[^"\\]|\\[\s\S])*"?|#[^\n\r]*/g, ' ').matchAll(/[{}]|\bmutation\b/gi)) {
        if (token === '{') depth++;
        else if (token === '}') depth--;
        else if (depth <= 0) return true;
      }
      return false;
    });
  } catch {
    return true;
  }
}

function operationsAllowed(body: string | undefined, allowed: string[]): boolean {
  try {
    const parsed: unknown = JSON.parse(body ?? '');
    return (Array.isArray(parsed) ? parsed : [parsed]).every((op) => allowed.includes((op as { operationName?: string })?.operationName ?? ''));
  } catch {
    return false;
  }
}

function retryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const secs = Number(header);
  if (Number.isFinite(secs)) return secs;
  const at = Date.parse(header);
  return Number.isNaN(at) ? undefined : Math.max(0, (at - Date.now()) / 1000);
}

export { BudgetExhausted };
