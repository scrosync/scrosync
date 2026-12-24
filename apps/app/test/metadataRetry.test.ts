import { expect, it } from 'vitest';
import { MetadataUnavailableError, patiently } from '../lib/metadataRetry';

const failing = (times: number, retryMs: number) => {
  let n = 0;
  return async () => {
    if (n++ < times) throw new MetadataUnavailableError(retryMs);
    return n;
  };
};
const waits = () => {
  const ms: number[] = [];
  return { ms, wait: async (x: number) => void ms.push(x) };
};

it('waits as long as the server asked, then longer each time', async () => {
  const w = waits();
  expect(await patiently(failing(3, 2000), { tries: 4, maxWaitMs: 60_000, wait: w.wait })).toBe(4);
  expect(w.ms).toEqual([2000, 10_000, 20_000]);
});

it('gives up after the last try or when the wait is too long', async () => {
  const w = waits();
  await expect(patiently(failing(9, 1000), { tries: 2, maxWaitMs: 60_000, wait: w.wait })).rejects.toThrow(MetadataUnavailableError);
  expect(w.ms).toEqual([1000]);
  await expect(patiently(failing(1, 90_000), { tries: 4, maxWaitMs: 60_000, wait: w.wait })).rejects.toThrow(/busy/);
  expect(w.ms).toEqual([1000]);
});

it('does not retry other errors', async () => {
  await expect(patiently(async () => { throw new Error('HTTP 500'); }, { tries: 4, maxWaitMs: 1 })).rejects.toThrow('HTTP 500');
});
