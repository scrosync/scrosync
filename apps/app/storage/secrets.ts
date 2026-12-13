import * as SecureStore from 'expo-secure-store';

// SecureStore keys allow only [A-Za-z0-9._-]; the shared "secret:" prefix (see secrets.web.ts) needs mapping.
const k = (key: string) => key.replaceAll(':', '.');

/** Native: Keychain / Keystore. Holds the refresh token and the cached E2EE master key. */
export const secrets = {
  get: (key: string) => SecureStore.getItemAsync(k(key)),
  set: async (key: string, value: string | null) => {
    if (value == null) await SecureStore.deleteItemAsync(k(key));
    else await SecureStore.setItemAsync(k(key), value);
  },
};
