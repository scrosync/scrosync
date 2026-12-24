import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { pageScript, type RunRequest } from '../bridge/protocol';

it('the page script gets its values unchanged, whatever characters they hold', () => {
  const odd = '</script><!-- \u2028\u2029 "\\ \' ${x} `';
  const req: RunRequest = { provider: odd, mode: 'incremental', checkpointJson: JSON.stringify({ odd }), prevSnapshot: null };
  const script = pageScript('', odd, req, 'posted.push(m);');
  expect(script).not.toMatch(/<|\u2028|\u2029/);

  const got: unknown[] = [];
  const posted: { invocationId: string }[] = [];
  const run = (provider: string, options: RunRequest & { emit: (items: unknown[]) => void }) => {
    got.push(provider, options.mode, options.checkpointJson, options.prevSnapshot);
    options.emit([]);
    return Promise.resolve();
  };
  runInNewContext(script, { ScroSyncAdapters: { run }, posted });
  expect(got).toEqual([odd, req.mode, req.checkpointJson, null]);
  expect(posted[0]!.invocationId).toBe(odd);
});
