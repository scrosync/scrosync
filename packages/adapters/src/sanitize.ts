// No imports and erasable-only TypeScript: scripts/sanitize-har.ts runs this file directly with Node.

/** One captured response, safe to commit: no headers, no cookies, secrets and PII replaced. */
export interface FixtureEntry {
  method: string;
  url: string;
  status: number;
  requestBody?: unknown;
  body: unknown;
}

export interface Fixture {
  provider: string;
  capturedAt: string;
  entries: FixtureEntry[];
}

export interface SanitizeStats {
  total: number;
  kept: number;
  redacted: number;
}

/** Keys whose values are credentials: dropped outright, with everything below them. */
const SECRET_KEY = /pass(word)?|secret|token|auth|cookie|session|csrf|xsrf|signature|api_?key|bearer|credential|nonce|otp|pin$/i;
/** Keys holding personal data: dropped the same way. */
const PII_KEY = /e-?mail|phone|mobile|msisdn|(first|last|full|given|family|middle|sur|user|profile|nick|screen)_?name|address|street|^line_?\d$|^city$|zip|post_?code|postal|birth|dob|gender|avatar|ip_?addr|latitude|longitude|card_?holder|last_?4$/i;
/** Account-scoped identifiers: replaced by stable pseudonyms so relationships inside the fixture survive. */
const ID_KEY = /^(guid|esn|uuid)$|(account|profile|user|customer|device|member|household|subscriber|owner)_?(id|guid|uuid)s?$/i;
/** A person, or a device of theirs: names below it are personal data... */
const PERSON_KEY = /^(me|self|person|kids?)$|(account|profile|user|customer|device|member|household|subscriber|owner|viewer)(s|_?(info|data|details|settings|list))?$/i;
const NAME_KEY = /^(?!__type).*names?$|^(alias|initials|label)$/i;
/** ...until a title or a part of the page begins, whose name an adapter needs. */
const CONTENT_KEY = /(title|genre|movie|show|series|season|episode|video|program|template|widget)s?$/i;
/** Content needed to write adapters; never treated as secret even if the key looks like one. */
const KEEP_KEY = /^(sha256Hash|operationName|query)$/;

const JWT = /eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
/** Full, or shortened with "::". A time such as 12:30:45 has too few parts. */
const IPV6 = /\b(?:[0-9a-f]{1,4}:){5,7}[0-9a-f]{1,4}\b|\b(?:[0-9a-f]{1,4}:){1,7}:(?:[0-9a-f]{1,4}(?::[0-9a-f]{1,4})*)?/gi;
const OPAQUE = /^[A-Za-z0-9+/_=-]{40,}$/;

/** Patterns that must never appear in a written fixture. */
const RESIDUAL: [string, RegExp][] = [
  ['jwt', /eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/],
  ['email', /[\w.+-]+@[\w-]+\.[a-z]{2,}/i],
  ['bearer', /bearer\s+[\w.-]{10,}/i],
  ['cookie header', /"(set-)?cookie"\s*:/i],
  ['authorization header', /"authorization"\s*:/i],
  ['provider session cookie', /SecureNetflixId|NetflixId=|session-token|at-main|x-main|etp_rt|hotstarauth|_dd_s/i],
];

export function findSecrets(text: string): string[] {
  return RESIDUAL.filter(([, re]) => re.test(text)).map(([name]) => name);
}

interface HarEntry {
  request: { method: string; url: string; postData?: { text?: string } };
  response: { status: number; content: { mimeType?: string; text?: string; encoding?: string } };
}

/**
 * HAR -> fixture. Keeps JSON responses from the provider's own hosts only, at most maxEntries of them, and drops every
 * header and cookie. Throws if anything secret-looking survives, so a fixture is either clean or not written at all.
 */
export function sanitizeHar(har: unknown, opts: { provider: string; hosts: string[]; maxEntries?: number; capturedAt?: string }): { fixture: Fixture; stats: SanitizeStats } {
  const all = ((har as { log?: { entries?: HarEntry[] } })?.log?.entries ?? []) as HarEntry[];
  const stats: SanitizeStats = { total: all.length, kept: 0, redacted: 0 };
  const pseudonyms = new Map<string, string>();
  const ctx = { stats, pseudonyms };
  const onHost = (url: URL) => opts.hosts.some((h) => url.hostname === h || url.hostname.endsWith(`.${h.replace(/^www\./, '')}`));
  const entries: FixtureEntry[] = [];
  for (const e of all) {
    if (entries.length >= (opts.maxEntries ?? 20)) break;
    let url: URL;
    try {
      url = new URL(e.request.url);
    } catch {
      continue;
    }
    const content = e.response?.content ?? {};
    if (!onHost(url) || !(content.mimeType ?? '').includes('json') || !content.text) continue;
    const text = content.encoding === 'base64' ? new TextDecoder().decode(Uint8Array.from(atob(content.text), (c) => c.charCodeAt(0))) : content.text;
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      continue;
    }
    // Query params get the same key rules as JSON fields (secret, PII, account-id pseudonyms).
    for (const key of new Set(url.searchParams.keys())) url.searchParams.set(key, String(redactField(key, url.searchParams.get(key) ?? '', ctx)));
    url.pathname = url.pathname.split('/').map((seg) => redactString(decodeURIComponent(seg), ctx)).join('/');
    let requestBody: unknown;
    if (e.request.postData?.text) {
      try {
        requestBody = redact(JSON.parse(e.request.postData.text), ctx);
      } catch {
        requestBody = '[non-JSON body removed]';
      }
    }
    entries.push({ method: e.request.method, url: url.toString(), status: e.response.status, ...(requestBody !== undefined ? { requestBody } : {}), body: redact(body, ctx) });
  }
  stats.kept = entries.length;
  const fixture: Fixture = { provider: opts.provider, capturedAt: opts.capturedAt ?? new Date().toISOString().slice(0, 10), entries };
  const leaks = findSecrets(JSON.stringify(fixture));
  if (leaks.length) throw new Error(`refusing to write fixture: still contains ${leaks.join(', ')}`);
  return { fixture, stats };
}

interface Ctx {
  stats: SanitizeStats;
  pseudonyms: Map<string, string>;
}

/** What the keys above a value say about it: replace it by this mark, or it belongs to a person. */
type Above = '[REDACTED]' | '[PII]' | 'person' | null;

function redact(value: unknown, ctx: Ctx, key = '', above: Above = null): unknown {
  if (Array.isArray(value)) return value.map((v) => redactField(key, v, ctx, above));
  if (value && typeof value === 'object') {
    const person = PERSON_KEY.test(key);
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        // {"profiles": {"<account id>": {...}}}
        person && k.length >= 6 && /\d/.test(k) && v && typeof v === 'object' ? pseudonym(k, ctx) : k,
        // A person's own "id" is an account id like "userId".
        redactField(k === 'id' && person ? 'userId' : k, v, ctx, above),
      ]),
    );
  }
  return typeof value === 'string' ? redactString(value, ctx, key, above) : value;
}

function redactField(key: string, value: unknown, ctx: Ctx, above: Above = null): unknown {
  if (value === null || value === undefined) return value;
  const scalar = typeof value !== 'object';
  if (KEEP_KEY.test(key) && scalar && (above === null || above === 'person')) return value;
  let mark = above === 'person' ? null : above;
  if (!mark && SECRET_KEY.test(key)) mark = '[REDACTED]';
  if (!mark && (PII_KEY.test(key) || (above === 'person' && NAME_KEY.test(key)) || (scalar && typeof value !== 'boolean' && PERSON_KEY.test(key)))) mark = '[PII]';
  if (mark && scalar) {
    ctx.stats.redacted++;
    return mark;
  }
  if (mark) return redact(value, ctx, key, mark);
  if (ID_KEY.test(key) && (typeof value === 'string' || typeof value === 'number')) {
    ctx.stats.redacted++;
    return pseudonym(String(value), ctx);
  }
  return redact(value, ctx, key, PERSON_KEY.test(key) ? 'person' : CONTENT_KEY.test(key) ? null : above);
}

function redactString(s: string, ctx: Ctx, key = '', above: Above = null): string {
  if (/^\s*[[{]/.test(s)) {
    try {
      return JSON.stringify(redact(JSON.parse(s), ctx, key, above)); // JSON in a string, such as GraphQL variables in a URL
    } catch {
      // Only looks like JSON.
    }
  }
  let out = s.replace(JWT, () => (ctx.stats.redacted++, '[JWT]')).replace(EMAIL, () => (ctx.stats.redacted++, '[EMAIL]')).replace(IPV4, () => (ctx.stats.redacted++, '[IP]')).replace(IPV6, () => (ctx.stats.redacted++, '[IP]'));
  if (OPAQUE.test(out) && !/^[0-9a-f]{64}$/.test(out)) {
    ctx.stats.redacted++;
    out = '[TOKEN]';
  }
  return out;
}

function pseudonym(value: string, ctx: Ctx): string {
  let p = ctx.pseudonyms.get(value);
  if (!p) {
    p = `[ID-${ctx.pseudonyms.size + 1}]`;
    ctx.pseudonyms.set(value, p);
  }
  return p;
}
