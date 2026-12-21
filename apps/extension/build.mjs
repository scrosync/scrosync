import { build } from 'esbuild';
import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const providers = JSON.parse(readFileSync(require.resolve('@stream-sync/adapters/provider-config.json'), 'utf8')).providers;
const pkg = JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8'));
// Self-hosted app origins allowed to talk to the extension, e.g. STREAMSYNC_ORIGINS=https://streamsync.example.com
const extraOrigins = (process.env.STREAMSYNC_ORIGINS ?? '')
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);
const appOrigins = [...new Set(['http://localhost', 'http://127.0.0.1', ...extraOrigins])];
const appMatches = appOrigins.map((o) => `${o}/*`);
const providerHosts = [...new Set(Object.values(providers).flatMap((p) => p.hosts.map((h) => `https://${h}/*`)))];

const BROWSERS = ['chrome', 'firefox', 'safari'];
const OUT_DIRS = { chrome: 'dist', firefox: 'dist-firefox', safari: 'dist-safari' };

export function manifest(browser = 'chrome') {
  const base = {
    manifest_version: 3,
    name: 'StreamSync Companion',
    version: pkg.version,
    description: "Runs StreamSync's read-only history adapters inside your own signed-in streaming tabs.",
    icons: {
      16: 'icons/icon-16.png',
      32: 'icons/icon-32.png',
      48: 'icons/icon-48.png',
      96: 'icons/icon-96.png',
      128: 'icons/icon-128.png',
      256: 'icons/icon-256.png',
      512: 'icons/icon-512.png',
    },
    permissions: ['scripting', 'storage'],
    // Requested one provider at a time from the options page; nothing is granted at install.
    optional_host_permissions: providerHosts,
    options_page: 'options.html',
  };
  if (browser === 'chrome') {
    return {
      ...base,
      minimum_chrome_version: '120',
      background: { service_worker: 'background.js' },
      externally_connectable: { matches: appMatches },
    };
  }
  if (browser === 'firefox') {
    return {
      ...base,
      browser_specific_settings: {
        gecko: {
          id: 'streamsync-companion@streamsync.dev',
          strict_min_version: '142.0',
          data_collection_permissions: { required: ['none'] },
        },
      },
      background: { scripts: ['background.js'] },
      // Firefox has no externally_connectable for web pages; a content script bridges the app page.
      content_scripts: [{ matches: appMatches, js: ['content.js'], run_at: 'document_start' }],
    };
  }
  if (browser === 'safari') {
    return {
      ...base,
      browser_specific_settings: { safari: { strict_min_version: '17.0' } },
      background: { scripts: ['background.js'] },
      content_scripts: [{ matches: appMatches, js: ['content.js'], run_at: 'document_start' }],
    };
  }
  throw new Error(`unknown browser ${browser}; expected one of ${BROWSERS.join(', ')}`);
}

async function buildFor(browser) {
  const outdir = OUT_DIRS[browser];
  mkdirSync(outdir, { recursive: true });
  await build({
    entryPoints: {
      background: 'src/background.ts',
      relay: 'src/relay.ts',
      options: 'src/options.ts',
      content: 'src/content.ts',
    },
    bundle: true,
    format: 'iife',
    target: 'es2022',
    platform: 'browser',
    outdir,
    logLevel: 'warning',
  });
  copyFileSync(require.resolve('@stream-sync/adapters/dist/adapters.iife.js'), `${outdir}/adapters.iife.js`);
  copyFileSync('src/options.html', `${outdir}/options.html`);
  cpSync('icons', `${outdir}/icons`, { recursive: true });
  writeFileSync(`${outdir}/manifest.json`, `${JSON.stringify(manifest(browser), null, 2)}\n`);
  const where = { chrome: 'chrome://extensions', firefox: 'about:debugging#/runtime/this-firefox', safari: 'Safari Settings > Extensions' }[browser];
  console.log(`built ${outdir}/ (${browser}; load in ${where})`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = process.argv[2] ?? 'chrome';
  if (arg === 'all') {
    for (const b of BROWSERS) await buildFor(b);
  } else {
    await buildFor(arg);
  }
}
