#!/usr/bin/env bun
/**
 * Full-stack E2E test using Docker Compose:
 *   Postgres + OpenBao (real Transit KMS) + native ScroSync server + Mailpit (SMTP) + real Jellyfin.
 *
 * Usage:
 *   bun scripts/e2e-stack.mjs [--no-build] [--keep]
 *
 * Environment:
 *   E2E_HOST       host where Docker publishes ports (default 127.0.0.1; use remote Docker host IP if needed)
 *   E2E_API_PORT   host API port (default 18090)
 *   E2E_JELLYFIN_PORT host Jellyfin port (default 18096)
 *   E2E_MAILPIT_PORT  host Mailpit web/API port (default 18025)
 */
import { spawnSync } from 'node:child_process';
import { randomBytes, createHmac } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { existsSync } from 'node:fs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const host = process.env.E2E_HOST ?? '127.0.0.1';
const apiPort = process.env.E2E_API_PORT ?? '18090';
const jellyfinPort = process.env.E2E_JELLYFIN_PORT ?? '18096';
const apiBase = `http://${host}:${apiPort}`;
const jellyfinBase = `http://${host}:${jellyfinPort}`;
const mailpitPort = process.env.E2E_MAILPIT_PORT ?? '18025';
const mailpitBase = `http://${host}:${mailpitPort}`;
const composeFile = path.join(root, 'docker-compose.e2e.yml');
const project = process.env.E2E_PROJECT ?? 'scrosync-e2e';

const dodoSecret = randomBytes(32).toString('base64');
const dodoWebhookKey = `whsec_${dodoSecret}`;
const iapkitSecret = `openiap-${randomBytes(24).toString('hex')}`;
const composeEnv = {
  ...process.env,
  E2E_API_PORT: apiPort,
  E2E_JELLYFIN_PORT: jellyfinPort,
  E2E_MAILPIT_PORT: mailpitPort,
  DODO_PAYMENTS_WEBHOOK_KEY: dodoWebhookKey,
  IAPKIT_WEBHOOK_SECRET: iapkitSecret,
};

function log(step) {
  console.log(`• ${step}`);
}
function fail(message) {
  throw new Error(message);
}
function compose(...args) {
  const res = spawnSync('docker', ['compose', '-p', project, '-f', composeFile, ...args], {
    cwd: root,
    env: composeEnv,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (res.status !== 0) {
    fail(`docker compose ${args.join(' ')} failed:\n${res.stdout ?? ''}\n${res.stderr ?? ''}`);
  }
  return res.stdout ?? '';
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(name, url, timeoutMs = 180_000, check = (r) => r.ok) {
  const start = Date.now();
  let last = '';
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (await check(res)) return res;
      last = `${res.status}`;
    } catch (e) {
      last = String(e);
    }
    await sleep(1500);
  }
  fail(`${name} not ready at ${url} (${last})`);
}

async function request(method, url, { token, body, headers = {}, expected } = {}) {
  const res = await fetch(url, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  if (expected !== undefined) {
    const allowed = Array.isArray(expected) ? expected : [expected];
    if (!allowed.includes(res.status)) fail(`${method} ${url} expected ${allowed.join('/')} got ${res.status}: ${text}`);
  }
  return { status: res.status, body: json, text };
}

function signDodo(eventId, timestamp, body) {
  const key = Buffer.from(dodoSecret, 'base64');
  const sig = createHmac('sha256', key).update(`${eventId}.${timestamp}.${body}`).digest('base64');
  return `v1,${sig}`;
}

async function setupJellyfin() {
  // Public endpoint answers before the startup wizard finishes.
  await waitFor('Jellyfin', `${jellyfinBase}/System/Info/Public`, 180_000);
  let started = false;
  const info = await request('GET', `${jellyfinBase}/System/Info/Public`, { expected: 200 });
  started = info.body?.StartupWizardCompleted === true;
  if (!started) {
    await request('POST', `${jellyfinBase}/Startup/Configuration`, {
      body: { UICulture: 'en-US', MetadataCountryCode: 'US', PreferredMetadataLanguage: 'en' },
      expected: [200, 204],
    });
    // Jellyfin 12 creates the default user row when GET /Startup/User is first read.
    await request('GET', `${jellyfinBase}/Startup/User`, { expected: 200 });
    await request('POST', `${jellyfinBase}/Startup/RemoteAccess`, {
      body: { EnableRemoteAccess: true },
      expected: [200, 204],
    });
    await request('POST', `${jellyfinBase}/Startup/User`, {
      body: { Name: 'admin', Password: 'e2e-password-123' },
      expected: [200, 204],
    });
    await request('POST', `${jellyfinBase}/Startup/Complete`, { expected: [200, 204] });
  }
  const auth = await request('POST', `${jellyfinBase}/Users/AuthenticateByName`, {
    headers: {
      authorization: 'MediaBrowser Client="ScroSync E2E", Device="E2E", DeviceId="scrosync-e2e", Version="1.0"',
    },
    body: { Username: 'admin', Pw: 'e2e-password-123' },
    expected: 200,
  });
  if (!auth.body?.AccessToken || !auth.body?.User?.Id) fail(`Jellyfin auth failed: ${auth.text}`);
  return { token: auth.body.AccessToken, userId: auth.body.User.Id };
}

async function main() {
  if (!existsSync(composeFile)) fail('missing docker-compose.e2e.yml');
  try {
    log('starting Docker E2E stack (Postgres, OpenBao, server, Mailpit, Jellyfin)');
    compose('down', '-v', '--remove-orphans');
    const upArgs = ['up', '-d'];
    upArgs.push(args.has('--no-build') ? '--no-build' : '--build');
    compose(...upArgs);

    await waitFor('ScroSync server', `${apiBase}/healthz`, 180_000, async (r) => {
      if (!r.ok) return false;
      return (await r.json()).status === 'ok';
    });
    log(`server healthy at ${apiBase}`);

    const jellyfin = await setupJellyfin();
    log(`Jellyfin ready (user ${jellyfin.userId})`);

    // 1. Registration hits real Postgres + OpenBao Transit (email encryption/DEK wrap).
    const email = `e2e-${Date.now()}@test.scrosync.dev`;
    const reg = await request('POST', `${apiBase}/api/v1/auth/register`, {
      body: { email, password: 'correct horse battery' },
      expected: 201,
    });
    const access = reg.body.accessToken;
    const userId = reg.body.userId;
    log(`registered ${email}`);

    // 2. Trial access, sync push/pull.
    const status = await request('GET', `${apiBase}/api/v1/billing/status`, { token: access, expected: 200 });
    if (!status.body.hosted || !status.body.hasAccess || status.body.state !== 'TRIALING') {
      fail(`unexpected initial billing status: ${JSON.stringify(status.body)}`);
    }
    const now = new Date().toISOString();
    const key = 'show:tmdb:1399:s1:e1';
    await request('POST', `${apiBase}/api/v1/sync/push`, {
      token: access,
      body: {
        deviceId: 'e2e-device',
        mediaStates: [
          { canonicalKey: key, status: 'completed', playCount: 1, lastWatchedAt: now, updatedAt: now },
        ],
      },
      expected: 200,
    });
    const pulled = await request('GET', `${apiBase}/api/v1/sync/pull?sinceRev=0&limit=100`, { token: access, expected: 200 });
    if (!pulled.body.mediaStates?.some((s) => s.canonicalKey === key && s.status === 'completed')) {
      fail('sync pull did not return pushed state');
    }
    log('trial + sync push/pull verified');

    // Episodes are stored as JSON by hand: the native image must keep their record accessors.
    await request('POST', `${apiBase}/api/v1/metadata/cache`, {
      token: access,
      body: {
        tmdbId: 990001, mediaType: 'tv', title: 'Harbor Nine', genres: ['Drama'],
        episodes: [{ season: 1, episode: 1, airDate: '2024-01-01', name: 'Pilot', runtime: 50, stillPath: null, overview: null }],
        nextEpisode: { season: 1, episode: 2, airDate: '2099-01-01', name: 'Next', runtime: null, stillPath: null, overview: null },
      },
      expected: 204,
    });
    log('show metadata with episodes stored');

    // Password reset: the native image sends real SMTP to Mailpit; the emailed link sets a new password once.
    const resetEmail = `e2e-reset-${Date.now()}@test.scrosync.dev`;
    await request('POST', `${apiBase}/api/v1/auth/register`, { body: { email: resetEmail, password: 'correct horse battery' }, expected: 201 });
    await request('POST', `${apiBase}/api/v1/auth/password/forgot`, { body: { email: resetEmail }, expected: 202 });
    let resetText = null;
    for (let i = 0; i < 50 && !resetText; i++) {
      const found = await request('GET', `${mailpitBase}/api/v1/search?query=${encodeURIComponent(`to:"${resetEmail}"`)}`, { expected: 200 });
      if (found.body.messages_count > 0) resetText = (await request('GET', `${mailpitBase}/api/v1/message/${found.body.messages[0].ID}`, { expected: 200 })).body.Text;
      else await new Promise((r) => setTimeout(r, 200));
    }
    const resetToken = resetText?.match(/\/reset-password\?token=([A-Za-z0-9_-]+)/)?.[1];
    if (!resetToken) fail('no password reset email arrived in Mailpit');
    await request('POST', `${apiBase}/api/v1/auth/password/reset`, { body: { token: resetToken, password: 'a brand new passphrase' }, expected: 204 });
    await request('POST', `${apiBase}/api/v1/auth/login`, { body: { email: resetEmail, password: 'a brand new passphrase' }, expected: 200 });
    await request('POST', `${apiBase}/api/v1/auth/password/reset`, { body: { token: resetToken, password: 'another passphrase' }, expected: 400 });
    log('password reset email sent over SMTP and link used once');

    // 3. Real Jellyfin connector against actual Jellyfin container.
    const conn = await request('POST', `${apiBase}/api/v1/integrations/servers`, {
      token: access,
      body: {
        type: 'JELLYFIN',
        baseUrl: 'http://jellyfin:8096',
        token: jellyfin.token,
        externalUserId: jellyfin.userId,
        syncDirection: 'TWO_WAY',
      },
      expected: 201,
    });
    const syncReport = await request('POST', `${apiBase}/api/v1/integrations/servers/${conn.body.id}/sync`, {
      token: access,
      expected: 200,
    });
    if (syncReport.body.status !== 'OK') fail(`Jellyfin sync failed: ${JSON.stringify(syncReport.body)}`);
    log(`real Jellyfin connector sync OK (imported ${syncReport.body.imported}, exported ${syncReport.body.exported})`);

    // 4. Expire trial via DB, assert hosted paywall gate.
    compose('exec', '-T', 'db', 'psql', '-U', 'scrosync', '-d', 'scrosync', '-c',
      `UPDATE users SET created_at = now() - interval '8 days' WHERE id = '${userId}'`);
    const expired = await request('GET', `${apiBase}/api/v1/billing/status`, { token: access, expected: 200 });
    if (expired.body.hasAccess || expired.body.state !== 'EXPIRED') fail(`expected expired: ${JSON.stringify(expired.body)}`);
    const blocked = await request('GET', `${apiBase}/api/v1/sync/pull?sinceRev=0&limit=10`, {
      token: access,
      expected: 402,
    });
    if (blocked.body.error !== 'BILLING_REQUIRED') fail(`expected BILLING_REQUIRED: ${blocked.text}`);
    log('expired trial is blocked with 402 BILLING_REQUIRED');

    // 5. Real signed Dodo webhook activates annual; access returns.
    const nextBilling = new Date(Date.now() + 365 * 86_400_000).toISOString();
    const event = {
      type: 'subscription.active',
      timestamp: new Date().toISOString(),
      data: {
        subscription_id: 'sub_e2e_1',
        status: 'active',
        product_id: 'pdt_e2e_annual',
        customer: { customer_id: 'cus_e2e_1' },
        metadata: { user_id: userId, plan: 'annual' },
        next_billing_date: nextBilling,
        cancel_at_next_billing_date: false,
      },
    };
    const eventBody = JSON.stringify(event);
    const eventId = `evt_e2e_${Date.now()}`;
    const ts = String(Math.floor(Date.now() / 1000));
    const webhook = await request('POST', `${apiBase}/api/v1/billing/webhook/dodo`, {
      body: event,
      headers: {
        'webhook-id': eventId,
        'webhook-timestamp': ts,
        'webhook-signature': signDodo(eventId, ts, eventBody),
      },
      expected: 200,
    });
    if (!webhook.body.received) fail('webhook not acknowledged');
    const active = await request('GET', `${apiBase}/api/v1/billing/status`, { token: access, expected: 200 });
    if (!active.body.hasAccess || active.body.state !== 'ACTIVE' || active.body.plan !== 'annual') {
      fail(`expected ACTIVE annual: ${JSON.stringify(active.body)}`);
    }
    await request('GET', `${apiBase}/api/v1/sync/pull?sinceRev=0&limit=10`, { token: access, expected: 200 });
    log('signed Dodo webhook activated annual and restored sync access');

    // 6. IAPKit signed webhook rejects tampering and accepts a valid revocation event on a second user.
    const reg2 = await request('POST', `${apiBase}/api/v1/auth/register`, {
      body: { email: `e2e-${Date.now()}-2@test.scrosync.dev`, password: 'correct horse battery' },
      expected: 201,
    });
    const iapBody = JSON.stringify({
      eventId: `evt_iapkit_${Date.now()}`,
      eventType: 'entitlement.granted',
      eventVersion: '1.0',
      occurredAt: Date.now(),
      processedAt: Date.now(),
      store: 'apple',
      environment: 'production',
      userId: reg2.body.userId,
      productId: 'dev.scrosync.hosted.monthly',
    });
    const iapTs = String(Math.floor(Date.now() / 1000));
    const iapSig = 'v1=' + createHmac('sha256', iapkitSecret).update(`${iapTs}.${iapBody}`).digest('hex');
    await request('POST', `${apiBase}/api/v1/billing/webhook/iapkit`, {
      body: JSON.parse(iapBody),
      headers: { 'openiap-timestamp': iapTs, 'openiap-signature': 'v1=' + '0'.repeat(64) },
      expected: 401,
    });
    // A valid signature gets past the 401 above; the entitlement read behind it needs an IAPKIT_SECRET_KEY that this run does not have.
    const iapValid = await request('POST', `${apiBase}/api/v1/billing/webhook/iapkit`, {
      body: JSON.parse(iapBody),
      headers: { 'openiap-timestamp': iapTs, 'openiap-signature': iapSig },
    });
    if (![200, 502, 503].includes(iapValid.status)) fail(`unexpected IAPKit webhook status ${iapValid.status}: ${iapValid.text}`);
    log('IAPKit webhook signature verified');

    console.log('\nE2E PASS: real Postgres, OpenBao Transit, native server, SMTP password reset, Jellyfin, hosted billing gate and webhooks.');
  } finally {
    if (!args.has('--keep')) {
      try {
        compose('down', '-v', '--remove-orphans');
      } catch {
        // best effort cleanup
      }
    }
  }
}

main().catch((err) => {
  console.error(`E2E FAIL: ${err.message}`);
  process.exit(1);
});
