/**
 * Web has no refresh token to store (HttpOnly cookie). Secrets ("secret:" keys, e.g. the E2EE master key) live
 * only for the tab session; plain settings persist in localStorage.
 */
const area = (key: string) => (key.startsWith('secret:') ? globalThis.sessionStorage : globalThis.localStorage);

export const secrets = {
  get: async (key: string) => {
    try {
      return area(key)?.getItem(key) ?? null;
    } catch {
      return null;
    }
  },
  set: async (key: string, value: string | null) => {
    try {
      if (value == null) area(key)?.removeItem(key);
      else area(key)?.setItem(key, value);
    } catch {
      // Storage blocked (private mode): settings just won't persist.
    }
  },
};
