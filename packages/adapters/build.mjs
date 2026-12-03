import { build } from 'esbuild';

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
  const result = await bundle({ write: true });
  if (result.errors.length) process.exit(1);
  console.log('built dist/adapters.iife.js');
}
