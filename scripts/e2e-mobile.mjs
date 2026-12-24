#!/usr/bin/env node
/**
 * Mobile end-to-end runner (Maestro).
 *
 * 1. Runs the first-run onboarding flow, which registers a fresh account through the app UI.
 * 2. Seeds a small library for that account through the ScroSync sync API.
 * 3. Runs the signed-in flows in order against the installed app.
 *
 * Usage:
 *   bun scripts/e2e-mobile.mjs [--platform ios|android] [--device <udid>] [--server-url <url>] [--api-url <url>]
 *
 * The app must already be installed on a booted simulator/emulator, Metro must be serving it, and the
 * ScroSync server must be running. See apps/docs/content/docs/mobile-e2e.mdx.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appDir = path.join(root, 'apps', 'app');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      out[key] = next;
      i++;
    } else {
      out[key] = true;
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const platform = args.platform ?? process.env.E2E_PLATFORM;
if (platform && platform !== 'ios' && platform !== 'android') throw new Error(`Unknown platform "${platform}". Use ios or android.`);
const trimUrl = (url) => url.replace(/\/+$/, '');
const serverUrl = trimUrl(args['server-url'] ?? process.env.E2E_SERVER_URL ?? (platform === 'android' ? 'http://10.0.2.2:8080' : 'http://localhost:8080'));
const apiUrl = trimUrl(args['api-url'] ?? process.env.E2E_API_URL ?? serverUrl.replace('10.0.2.2', '127.0.0.1'));
const device = args.device ?? process.env.E2E_DEVICE_ID;
const password = process.env.E2E_PASSWORD ?? 'correct horse battery';
const email = process.env.E2E_EMAIL ?? `e2e-${Date.now()}@test.scrosync.dev`;
const homeMaestro = path.join(os.homedir(), '.maestro', 'bin', 'maestro');
const maestro = args.maestro ?? process.env.MAESTRO_BIN ?? (fs.existsSync(homeMaestro) ? homeMaestro : 'maestro');

function runMaestro(flow, extraEnv = {}) {
  const cmd = ['test', flow];
  if (device) cmd.push('--udid', device);
  else if (platform) cmd.push('-p', platform);
  const variables = { E2E_EMAIL: email, E2E_PASSWORD: password, E2E_SERVER_URL: serverUrl, ...extraEnv };
  for (const [key, value] of Object.entries(variables)) cmd.push('-e', `${key}=${value}`);
  const result = spawnSync(maestro, cmd, {
    cwd: appDir,
    stdio: 'inherit',
    env: {
      ...process.env,
      MAESTRO_CLI_NO_ANALYTICS: process.env.MAESTRO_CLI_NO_ANALYTICS ?? '1',
      MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED: process.env.MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED ?? 'true',
    },
  });
  if (result.error) throw new Error(`Could not run Maestro (${maestro}): ${result.error.message}`);
  if (result.status !== 0) throw new Error(`Maestro flow failed: ${flow}`);
}

async function api(method, pathname, body, token) {
  const res = await fetch(`${apiUrl}${pathname}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${apiUrl}${pathname} -> ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

async function assertServer() {
  try {
    await fetch(`${apiUrl}/api/v1/account`);
  } catch {
    throw new Error(
      `ScroSync server is not reachable at ${apiUrl}.\n` +
        `Start it first (for example "cd apps/server && ./gradlew bootTestRun", or docker compose) and pass --api-url / E2E_API_URL if it is elsewhere.`,
    );
  }
}

async function seedLibrary() {
  const login = await api('POST', '/api/v1/auth/login', { email, password });
  const token = login.accessToken;
  const iso = (daysAgo) => new Date(Date.now() - daysAgo * 86_400_000).toISOString();
  const now = new Date().toISOString();
  const state = (canonicalKey, mediaType, tmdbId, status, extra = {}) => ({
    canonicalKey,
    mediaType,
    tmdbId,
    status,
    playCount: 0,
    hiddenFromProgress: false,
    deleted: false,
    updatedAt: now,
    ...extra,
  });
  const event = (id, canonicalKey, mediaType, tmdbId, title, watchedAt, extra = {}) => ({
    clientEventId: id,
    canonicalKey,
    provider: 'e2e-seed',
    mediaType,
    tmdbId,
    title,
    watchedAt,
    timestampPrecision: 'exact',
    progressPct: 100,
    status: 'completed',
    deleted: false,
    updatedAt: watchedAt,
    ...extra,
  });

  const states = [
    state('show:tmdb:1399', 'series', 1399, 'in_progress', { playCount: 3, maxProgressPct: 18, firstWatchedAt: iso(4), lastWatchedAt: iso(1) }),
    state('movie:tmdb:603', 'movie', 603, 'completed', { playCount: 1, maxProgressPct: 100, userRating: 9, firstWatchedAt: iso(3), lastWatchedAt: iso(2) }),
    state('movie:tmdb:27205', 'movie', 27205, 'completed', { playCount: 1, maxProgressPct: 100, userRating: 8, firstWatchedAt: iso(21), lastWatchedAt: iso(20) }),
    state('show:tmdb:95396', 'series', 95396, 'plan_to_watch'),
  ];
  const events = [
    event('e2e-matrix', 'movie:tmdb:603', 'movie', 603, 'The Matrix', iso(2), { imdbId: 'tt0133093' }),
    event('e2e-inception', 'movie:tmdb:27205', 'movie', 27205, 'Inception', iso(20), { imdbId: 'tt1375666' }),
    event('e2e-got', 'show:tmdb:1399:s1:e1', 'episode', 1399, 'Game of Thrones', iso(1), { seriesTitle: 'Game of Thrones', season: 1, episode: 1, imdbId: 'tt0944947' }),
  ];
  const weekend = crypto.randomUUID();
  const lists = [
    { id: weekend, name: 'Weekend', isSmart: false, exposeInStremio: true, deleted: false, updatedAt: now },
  ];
  const listItems = [
    ['movie:tmdb:603', 1],
    ['movie:tmdb:27205', 2],
    ['movie:tmdb:157336', 3],
  ].map(([canonicalKey, rankOrder]) => ({ listId: weekend, canonicalKey, rankOrder, addedAt: now, deleted: false, updatedAt: now }));

  await api('POST', '/api/v1/sync/push', { deviceId: 'e2e-seed', watchEvents: events, mediaStates: states, lists, listItems }, token);
}

async function main() {
  console.log(`ScroSync mobile E2E`);
  console.log(`  app:    dev.scrosync.app`);
  console.log(`  device: ${device ?? platform ?? 'first booted simulator/emulator'}`);
  console.log(`  server: ${serverUrl} (api ${apiUrl})`);
  console.log(`  user:   ${email}`);
  await assertServer();

  console.log('\n[1/3] First-run onboarding');
  runMaestro('.maestro/onboarding/01-first-run.yaml');

  console.log('\n[2/3] Seeding library for the new account');
  await seedLibrary();

  console.log('\n[3/3] Signed-in flows');
  for (const flow of ['.maestro/flows/02-home-library.yaml', '.maestro/flows/03-settings-search.yaml', '.maestro/flows/04-logout-login.yaml']) {
    runMaestro(flow);
  }
  console.log('\nMobile E2E passed.');
}

main().catch((error) => {
  console.error(`\n${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
