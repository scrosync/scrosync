import { sha256Hex } from '@stream-sync/core/ids';
import { PROVIDERS } from './config';
import { SecurityViolationError } from './errors';
import { registry } from './registry';
import { runAdapter, type RunOptions, type RunResult } from './runner';

// The page's fetch as it was when the bundle loaded: same cookies, same headers, nothing spoofed (invariants 3 and 6).
const pageFetch: typeof fetch = globalThis.fetch.bind(globalThis);

export type InvokeOptions = Pick<RunOptions, 'mode' | 'checkpointJson' | 'prevSnapshot' | 'emit'>;

/**
 * IIFE entry (global StreamSyncAdapters), executed identically in the mobile hidden WebView and in the extension's
 * MAIN-world script. The transport supplies emit() for the 50-item chunks.
 */
export async function run(provider: string, opts: InvokeOptions): Promise<RunResult> {
  const adapter = registry.get(provider);
  const config = PROVIDERS[provider];
  if (!adapter || !config) throw new Error(`no adapter for ${provider}`);
  if (!config.hosts.includes(globalThis.location.hostname)) throw new SecurityViolationError(`${provider} adapter on ${globalThis.location.hostname}`);
  // Some pages sign in after load (Apple TV's MusicKit): re-read the page for up to 5 s. No requests.
  let profile = adapter.profile();
  for (let i = 0; !profile && i < 10; i++) profile = await new Promise<void>((r) => setTimeout(r, 500)).then(() => adapter.profile());
  if (!profile) {
    // Signed out or sitting on the profile picker: ask the user, send nothing.
    return {
      release: { provider, status: 'NEEDS_REAUTH', cooldownUntil: null, checkpointJson: opts.checkpointJson ?? '{}' },
      emitted: 0,
      requests: 0,
      snapshot: null,
      drift: null,
      error: 'no active profile in the page',
    };
  }
  // Hashed so the raw profile GUID never leaves the page.
  const profileHash = sha256Hex(`${provider}|${profile}`).slice(0, 32);
  return runAdapter(adapter, { ...opts, profileHash, origin: globalThis.location.origin, fetch: pageFetch });
}

export const providers = (): string[] => [...registry.keys()];
