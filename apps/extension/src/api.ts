/**
 * Promise-based WebExtension API. Firefox and Safari expose `browser`; Chromium exposes `chrome`
 * (MV3 methods return promises there too). `browser` also exists in Chrome forks that ship it.
 */
type ExtApi = typeof chrome;

const g = globalThis as unknown as { browser?: ExtApi; chrome?: ExtApi };
export const ext = (g.browser ?? g.chrome) as ExtApi;
