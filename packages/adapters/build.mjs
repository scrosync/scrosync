import { build } from 'esbuild';
import { mkdirSync, writeFileSync } from 'node:fs';

/** One self-contained ES2022 IIFE (global StreamSyncAdapters) with every dependency inlined. */
export function bundle({ entry = 'src/entry.ts', outfile = 'dist/adapters.iife.js', write = true } = {}) {
  return build({
    entryPoints: [entry],
    bundle: true,
    format: 'iife',
    globalName: 'StreamSyncAdapters',
    target: 'es2022',
    platform: 'browser',
    minify: true,
    legalComments: 'none',
    logLevel: 'silent',
    write,
    outfile,
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = await bundle({ write: false });
  if (result.errors.length) process.exit(1);
  const code = result.outputFiles[0].text;
  mkdirSync('dist', { recursive: true });
  writeFileSync('dist/adapters.iife.js', code);
  // The mobile app injects the bundle as a string (see "./bundle" in package.json exports).
  writeFileSync('dist/bundle.mjs', `export default ${JSON.stringify(code)};\n`);
  console.log(`built dist/adapters.iife.js (${code.length} bytes)`);
}
