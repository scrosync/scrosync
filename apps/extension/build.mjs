import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const providers = JSON.parse(readFileSync(require.resolve('@scrosync/adapters/provider-config.json'), 'utf8')).providers;
const pkg = JSON.parse(readFileSync(new URL('package.json', import.meta.url), 'utf8'));
// Self-hosted app origins allowed to talk to the extension, e.g. SCROSYNC_ORIGINS=https://scrosync.example.com
const extraOrigins = (process.env.SCROSYNC_ORIGINS ?? '')
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);
const LOCAL = ['http://localhost', 'http://127.0.0.1'];
// Only services checked against the real site; src/providers.ts offers the same ones.
const providerHosts = [...new Set(Object.values(providers).filter((p) => p.verified).flatMap((p) => p.hosts.map((h) => `https://${h}/*`)))];

const BROWSERS = ['chrome', 'firefox', 'safari'];
const OUT_DIRS = { chrome: 'dist', firefox: 'dist-firefox', safari: 'dist-safari' };

export function manifest(browser = 'chrome', { origins = extraOrigins, store = false } = {}) {
  const appMatches = [...new Set([...(store ? [] : LOCAL), ...origins])].map((o) => `${o}/*`);
  const base = {
    manifest_version: 3,
    name: 'ScroSync Companion',
    version: pkg.version,
    description: 'Lets your ScroSync library read your watch history from streaming services you are signed in to. Read-only.',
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
          id: 'scrosync-companion@scrosync.dev',
          strict_min_version: '142.0',
          // It hands the watch history shown on provider pages to the ScroSync page, which may sync it to a server.
          data_collection_permissions: { required: ['websiteContent'] },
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

async function buildFor(browser, options) {
  const outdir = OUT_DIRS[browser];
  rmSync(outdir, { recursive: true, force: true });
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
  copyFileSync(require.resolve('@scrosync/adapters/dist/adapters.iife.js'), `${outdir}/adapters.iife.js`);
  copyFileSync('src/options.html', `${outdir}/options.html`);
  cpSync('icons', `${outdir}/icons`, { recursive: true });
  writeFileSync(`${outdir}/manifest.json`, `${JSON.stringify(manifest(browser, options), null, 2)}\n`);
  const where = { chrome: 'chrome://extensions', firefox: 'about:debugging#/runtime/this-firefox', safari: 'Safari Settings > Extensions' }[browser];
  console.log(`built ${outdir}/ (${browser}; load in ${where})`);
}

/** Zips for the Chrome Web Store and Firefox Add-ons: only the real app origin may talk to them, never localhost. */
async function packageForStores() {
  const bad = extraOrigins.filter((o) => !/^https:\/\/[^/]+$/.test(o));
  if (!extraOrigins.length || bad.length) {
    console.error('Set SCROSYNC_ORIGINS to the https address of the app, e.g. SCROSYNC_ORIGINS=https://app.example.com bun run package');
    process.exit(1);
  }
  mkdirSync('release', { recursive: true });
  for (const browser of ['chrome', 'firefox']) {
    await buildFor(browser, { store: true });
    const zip = `release/scrosync-companion-${pkg.version}-${browser}.zip`;
    rmSync(zip, { force: true });
    execFileSync('zip', ['-qrX', `../${zip}`, '.'], { cwd: OUT_DIRS[browser] });
    console.log(`packaged ${zip}`);
    // The zip is made; put back the unpacked dev build, which also allows the local app.
    await buildFor(browser);
  }
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const arg = process.argv[2] ?? 'chrome';
  if (arg === 'package') {
    await packageForStores();
  } else if (arg === 'all') {
    for (const b of BROWSERS) await buildFor(b);
  } else {
    await buildFor(arg);
  }
}
