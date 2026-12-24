import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const device = here('./test/device.ts');

/** Tests run the real app code in Node. Native modules come from test/device.ts. */
export default defineConfig({
  resolve: {
    alias: [
      { find: '@/bridge/transport', replacement: here('./bridge/transport.native.ts') },
      ...[
        'react-native', '@preeternal/react-native-cookie-manager', 'expo-crypto', 'expo-document-picker', 'expo-file-system',
        'expo-image', 'expo-secure-store', 'expo-sharing', 'expo-sqlite',
      ].map((find) => ({ find, replacement: device })),
      { find: /^@\//, replacement: here('./') },
    ],
  },
});
