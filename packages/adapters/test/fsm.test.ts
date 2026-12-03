import { describe, expect, it } from 'vitest';
import { successCooldownMs, transition } from '../src/fsm';
import { runAdapter } from '../src/runner';
import { base, fakeHistory, json, scripted } from './helpers';

const HOUR = 3_600_000;
const NOW = new Date('2026-12-04T12:00:00Z');
const hoursUntil = (iso: string | null) => (Date.parse(iso!) - NOW.getTime()) / HOUR;

async function runWith(response: Response | (() => Response), checkpoint?: object) {
  const s = scripted(response);
  const result = await runAdapter(fakeHistory, { ...base, mode: 'backfill', emit: () => {}, fetch: s.fetch, checkpointJson: checkpoint ? JSON.stringify(checkpoint) : null });
  return { result, calls: s.calls };
}

describe('circuit breaker', () => {
  it('401 -> NEEDS_REAUTH after exactly one request', async () => {
    const { result, calls } = await runWith(json({}, 401));
    expect(result.release.status).toBe('NEEDS_REAUTH');
    expect(calls).toHaveLength(1);
  });

  it('200 with an HTML login page -> NEEDS_REAUTH', async () => {
    const { result, calls } = await runWith(new Response('<html><form action="/login"></form></html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    expect(result.release.status).toBe('NEEDS_REAUTH');
    expect(calls).toHaveLength(1);
  });

  it('403 -> 48 h cooldown, a second strike -> 96 h, no retries', async () => {
    const first = await runWith(json({}, 403));
    expect(first.result.release.status).toBe('COOLDOWN');
    expect(hoursUntil(first.result.release.cooldownUntil)).toBe(48);
    expect(first.calls).toHaveLength(1);
    const second = await runWith(json({}, 403), JSON.parse(first.result.release.checkpointJson));
    expect(hoursUntil(second.result.release.cooldownUntil)).toBe(96);
    expect(JSON.parse(second.result.release.checkpointJson).strikes).toBe(2);
  });

  it('a CAPTCHA page served as 200 counts as a WAF block', async () => {
    const { result } = await runWith(new Response('<html><div id="px-captcha"></div></html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    expect(result.release.status).toBe('COOLDOWN');
    expect(hoursUntil(result.release.cooldownUntil)).toBe(48);
  });

  it('429 -> max(Retry-After, 24 h)', async () => {
    expect(hoursUntil((await runWith(json({}, 429, { 'retry-after': '3600' }))).result.release.cooldownUntil)).toBe(24);
    expect(hoursUntil((await runWith(json({}, 429, { 'retry-after': String(72 * 3600) }))).result.release.cooldownUntil)).toBe(72);
  });

  it('5xx aborts immediately without a retry and waits for the next window', async () => {
    for (const status of [500, 502, 503, 504]) {
      const { result, calls } = await runWith(json({}, status));
      expect(calls).toHaveLength(1);
      expect(result.release.status).toBe('COOLDOWN');
      expect(result.emitted).toBe(0);
    }
  });

  it('a response that no longer matches the schema -> SCHEMA_DRIFT_PAUSED with a value-free shape', async () => {
    const { result } = await runWith(json({ items: [{ id: 'x1', name: 'Secret Title', date: 5 }] }));
    expect(result.release.status).toBe('SCHEMA_DRIFT_PAUSED');
    expect(result.drift?.issues.map((i) => i.path)).toContain('items.0.title');
    expect(JSON.stringify(result.drift?.shape)).not.toContain('Secret Title');
    expect(result.drift?.shape).toEqual({ items: [{ id: 'string', name: 'string', date: 'number' }] });
  });

  it('success -> cooldown of 6–12 h with -15 %..+25 % jitter, strikes reset', async () => {
    const { result } = await runWith(() => json({ items: [] }), { strikes: 1 });
    expect(result.release.status).toBe('COOLDOWN');
    expect(JSON.parse(result.release.checkpointJson).strikes).toBe(0);
    for (const r of [0, 0.25, 0.5, 0.75, 0.999]) {
      const h = successCooldownMs(() => r) / HOUR;
      expect(h).toBeGreaterThanOrEqual(6 * 0.85);
      expect(h).toBeLessThanOrEqual(12 * 1.25);
    }
    expect(successCooldownMs(() => 0) / HOUR).toBeCloseTo(6 * 0.85);
    expect(successCooldownMs(() => 0.99999) / HOUR).toBeCloseTo(12 * 1.25, 2);
  });

  it('transition table never retries: every failure ends in a terminal or cooldown state', () => {
    for (const type of ['unauthorized', 'html', 'waf', 'rate_limited', 'server_error', 'schema_drift'] as const) {
      expect(['COOLDOWN', 'NEEDS_REAUTH', 'SCHEMA_DRIFT_PAUSED']).toContain(transition({ type }, 0, NOW).status);
    }
  });

  it('items from another profile abort the run', async () => {
    const s = scripted(json({ items: [{ id: 'a', title: 'A', date: '2026-12-01' }] }));
    const otherProfile = { ...fakeHistory, async *history() { yield { next: null, items: [{ provider: 'netflix', providerItemId: 'a', profileHash: 'someone-else', kind: 'movie' as const, title: 'A', watchedAt: '2026-12-01', precision: 'day_only' as const, status: 'completed' as const }] }; } };
    await expect(runAdapter(otherProfile, { ...base, mode: 'incremental', emit: () => {}, fetch: s.fetch })).rejects.toThrow(/another profile/);
  });
});
