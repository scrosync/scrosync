import { registry } from './registry';
import { runAdapter, type RunOptions, type RunResult } from './runner';

// The page's fetch as it was when the bundle loaded: same cookies, same headers, nothing spoofed (invariants 3 and 6).
const pageFetch: typeof fetch = globalThis.fetch.bind(globalThis);

/**
 * IIFE entry (global StreamSyncAdapters), executed identically in the mobile hidden WebView and in the extension's
 * MAIN-world script. Only run() and providers() are exposed; the transport supplies emit() for 50-item chunks.
 */
export function run(provider: string, opts: Omit<RunOptions, 'origin' | 'fetch'>): Promise<RunResult> {
  const adapter = registry.get(provider);
  if (!adapter) return Promise.reject(new Error(`no adapter for ${provider}`));
  return runAdapter(adapter, { ...opts, origin: globalThis.location.origin, fetch: pageFetch });
}

export const providers = (): string[] => [...registry.keys()];
