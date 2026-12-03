// Usage: pnpm sanitize-har .tmp/raw.har packages/adapters/__fixtures__/<provider>.json
// One-shot HAR -> committed fixture (spec §8D). Prints counts only, never content, and always deletes the raw HAR.
import { readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import config from '../packages/adapters/src/provider-config.json' with { type: 'json' };
import { sanitizeHar } from '../packages/adapters/src/sanitize.ts';

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error('usage: sanitize-har <raw.har> <fixture.json>');
  process.exit(2);
}
const provider = basename(output, '.json');
const entry = (config.providers as Record<string, { hosts: string[] }>)[provider];
try {
  if (!entry) throw new Error(`unknown provider "${provider}" (fixture name must match provider-config.json)`);
  const { fixture, stats } = sanitizeHar(JSON.parse(readFileSync(input, 'utf8')), { provider, hosts: entry.hosts });
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, `${JSON.stringify(fixture, null, 2)}\n`);
  console.log(`kept ${stats.kept} of ${stats.total} entries, redacted ${stats.redacted} values -> ${output}`);
} catch (e) {
  console.error(`sanitize-har: ${e instanceof Error ? e.message : String(e)}; no fixture written`);
  process.exitCode = 1;
} finally {
  rmSync(input, { force: true });
  console.log(`deleted ${input}`);
}
