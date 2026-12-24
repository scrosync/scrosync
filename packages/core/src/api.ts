import type { z } from 'zod';

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(`${status} ${code}`);
  }
}

export interface ApiOptions {
  baseUrl: string;
  /** Web: refresh token lives in an HttpOnly cookie (X-Client-Type: web). Native: kept in secure storage. */
  web: boolean;
  fetch?: typeof fetch;
  loadRefreshToken?: () => Promise<string | null>;
  saveRefreshToken?: (token: string | null) => Promise<void>;
  /** Called when there is no refresh token, or it is rejected (expired, revoked, reuse detected). */
  onSignedOut?: () => void;
}

interface Session {
  userId: string;
  accessToken: string;
  expiresIn: number;
  refreshToken?: string;
}

export class ApiClient {
  private accessToken: string | null = null;
  private refreshing: Promise<boolean> | null = null;
  /** How far the server's clock is ahead of this device's, from its last answer; null until one said. */
  clockSkewMs: number | null = null;

  constructor(readonly opts: ApiOptions) {}

  private get http() {
    return this.opts.fetch ?? globalThis.fetch.bind(globalThis);
  }

  private headers(json: boolean): Record<string, string> {
    return {
      ...(json ? { 'Content-Type': 'application/json' } : {}),
      ...(this.opts.web ? { 'X-Client-Type': 'web' } : {}),
    };
  }

  private async accept(res: Response): Promise<void> {
    const s = (await res.json()) as Session;
    this.accessToken = s.accessToken;
    if (!this.opts.web) await this.opts.saveRefreshToken?.(s.refreshToken ?? null);
  }

  async signIn(email: string, password: string, register = false, inviteCode?: string): Promise<void> {
    const res = await this.http(`${this.opts.baseUrl}/api/v1/auth/${register ? 'register' : 'login'}`, {
      method: 'POST',
      headers: this.headers(true),
      credentials: 'include',
      body: JSON.stringify(inviteCode ? { email, password, inviteCode } : { email, password }),
    });
    if (!res.ok) throw new ApiError(res.status, await errorCode(res));
    await this.accept(res);
  }

  /** Emails a reset link when the account exists. The server answers the same either way. */
  requestPasswordReset(email: string): Promise<void> {
    return this.signedOut('/api/v1/auth/password/forgot', { email });
  }

  /** Sets a new password from an emailed link. Every device must sign in again. */
  resetPassword(token: string, password: string): Promise<void> {
    return this.signedOut('/api/v1/auth/password/reset', { token, password });
  }

  private async signedOut(path: string, body: unknown): Promise<void> {
    const res = await this.http(`${this.opts.baseUrl}${path}`, { method: 'POST', headers: this.headers(true), body: JSON.stringify(body) });
    if (!res.ok) throw new ApiError(res.status, await errorCode(res));
  }

  /** Single-flight; on web also serialized across tabs, since two tabs replaying one cookie would trip reuse detection. */
  refresh(): Promise<boolean> {
    this.refreshing ??= withCrossTabLock(() => this.doRefresh()).finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  private async doRefresh(): Promise<boolean> {
    const token = this.opts.web ? null : await this.opts.loadRefreshToken?.();
    if (!this.opts.web && !token) {
      this.accessToken = null;
      this.opts.onSignedOut?.();
      return false;
    }
    const res = await this.http(`${this.opts.baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: this.headers(true),
      credentials: 'include',
      body: JSON.stringify(token ? { refreshToken: token } : {}),
    });
    if (res.status === 401) {
      this.accessToken = null;
      if (!this.opts.web) await this.opts.saveRefreshToken?.(null);
      this.opts.onSignedOut?.();
      return false;
    }
    if (!res.ok) throw new ApiError(res.status, await errorCode(res));
    await this.accept(res);
    return true;
  }

  async signOut(): Promise<void> {
    const token = this.opts.web ? null : await this.opts.loadRefreshToken?.();
    await this.http(`${this.opts.baseUrl}/api/v1/auth/logout`, {
      method: 'POST',
      headers: this.headers(true),
      credentials: 'include',
      body: JSON.stringify(token ? { refreshToken: token } : {}),
    }).catch(() => undefined);
    this.accessToken = null;
    if (!this.opts.web) await this.opts.saveRefreshToken?.(null);
  }

  async request<T>(method: string, path: string, body?: unknown, schema?: z.ZodType<T>): Promise<T> {
    if (!this.accessToken) await this.refresh();
    let res = await this.send(method, path, body);
    if (res.status === 401 && (await this.refresh())) res = await this.send(method, path, body);
    if (!res.ok) throw new ApiError(res.status, await errorCode(res));
    if (res.status === 204) return undefined as T;
    const json = await res.json();
    return schema ? schema.parse(json) : (json as T);
  }

  /** The only place that sends the access token: the server rejects /auth calls that carry an expired one. */
  private async send(method: string, path: string, body?: unknown) {
    const res = await this.http(`${this.opts.baseUrl}${path}`, {
      method,
      headers: { ...this.headers(body !== undefined), ...(this.accessToken ? { Authorization: `Bearer ${this.accessToken}` } : {}) },
      credentials: 'include',
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const date = Date.parse(res.headers.get('Date') ?? '');
    if (!Number.isNaN(date)) this.clockSkewMs = date - Date.now();
    return res;
  }
}

async function errorCode(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    return body.error ?? res.statusText;
  } catch {
    return res.statusText;
  }
}

async function withCrossTabLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = (globalThis as { navigator?: { locks?: { request: (name: string, cb: () => Promise<T>) => Promise<T> } } }).navigator?.locks;
  return locks ? locks.request('scrosync-refresh', fn) : fn();
}
