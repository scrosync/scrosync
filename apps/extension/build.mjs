import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const providers = JSON.parse(readFileSync(require.resolve('@stream-sync/adapters/provider-config.json'), 'utf8')).providers;
// Self-hosted app origins allowed to talk to the extension, e.g. STREAMSYNC_ORIGINS=https://streamsync.example.com
const origins = (process.env.STREAMSYNC_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean).map((o) => `${o.replace(/\/+$/, '')}/*`);

export function manifest() {
  return {
    manifest_version: 3,
    name: 'StreamSync Companion',
    version: JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8')).version,
    description: "Runs StreamSync's read-only history adapters inside your own signed-in streaming tabs.",
    minimum_chrome_version: '120',
    background: { service_worker: 'background.js', type: 'module' },
    permissions: ['scripting', 'storage'],
    // Requested one provider at a time from the options page; nothing is granted at install.
    optional_host_permissions: [...new Set(Object.values(providers).flatMap((p) => p.hosts.map((h) => `https://${h}/*`)))],
    externally_connectable: { matches: ['http://localhost/*', 'http://127.0.0.1/*', ...origins] },
    options_page: 'options.html',
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  mkdirSync('dist', { recursive: true });
  await build({
    entryPoints: { background: 'src/background.ts', relay: 'src/relay.ts', options: 'src/options.ts' },
    bundle: true,
    format: 'esm',
    target: 'es2022',
    platform: 'browser',
    outdir: 'dist',
    logLevel: 'warning',
  });
  copyFileSync(require.resolve('@stream-sync/adapters/dist/adapters.iife.js'), 'dist/adapters.iife.js');
  copyFileSync('src/options.html', 'dist/options.html');
  writeFileSync('dist/manifest.json', `${JSON.stringify(manifest(), null, 2)}\n`);
  console.log('built dist/ (load unpacked in chrome://extensions)');
}
