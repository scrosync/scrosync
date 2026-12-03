import * as SecureStore from 'expo-secure-store';

/** Native: Keychain / Keystore. Holds the refresh token and the cached E2EE master key. */
export const secrets = {
  get: (key: string) => SecureStore.getItemAsync(key),
  set: async (key: string, value: string | null) => {
    if (value == null) await SecureStore.deleteItemAsync(key);
    else await SecureStore.setItemAsync(key, value);
  },
};
