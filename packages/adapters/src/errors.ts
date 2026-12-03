/** A request the read-only guard refused. Never caught by adapters; always ends the run. */
export class SecurityViolationError extends Error {
  override readonly name = 'SecurityViolationError';
}

/** The provider answered with something the circuit breaker must act on. */
export type ResponseKind = 'unauthorized' | 'html' | 'waf' | 'rate_limited' | 'server_error' | 'unexpected_status';

export class ProviderResponseError extends Error {
  override readonly name = 'ProviderResponseError';
  constructor(
    readonly kind: ResponseKind,
    readonly status: number,
    readonly retryAfterSec?: number,
  ) {
    super(`${kind} (${status})`);
  }
}

/** The provider's JSON no longer matches the adapter's schema. shape holds key/type structure only, never values. */
export class SchemaDriftError extends Error {
  override readonly name = 'SchemaDriftError';
  constructor(
    readonly issues: { path: string; message: string }[],
    readonly shape: unknown,
  ) {
    super(`schema drift: ${issues.map((i) => i.path).join(', ')}`);
  }
}

/** Request budget used up: a normal end of a run, not an error. */
export class BudgetExhausted extends Error {
  override readonly name = 'BudgetExhausted';
}
