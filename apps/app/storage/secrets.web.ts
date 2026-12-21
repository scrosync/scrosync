import { isTauri } from './runtime';
import { tauri } from './tauri';

/**
 * Web has no refresh token to store (HttpOnly cookie). Secrets ("secret:" keys, e.g. the E2EE master key) live
 * only for the tab session; plain settings persist in localStorage.
 * Desktop (Tauri): only secrets (refresh token, E2EE master key, TMDB token) go to the OS keychain/credential
 * store; server URL and device id stay in localStorage.
 */
const area = (key: string) => (key.startsWith('secret:') ? globalThis.sessionStorage : globalThis.localStorage);
const isSecret = (key: string) => key === 'refreshToken' || key.startsWith('secret:');

const storage = {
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

const desktopSecrets = {
  get: (key: string) => (isSecret(key) ? tauri.secretGet(key) : storage.get(key)),
  set: (key: string, value: string | null) =>
    isSecret(key) ? (value == null ? tauri.secretDelete(key) : tauri.secretSet(key, value)) : storage.set(key, value),
};

export const secrets = isTauri ? desktopSecrets : storage;
