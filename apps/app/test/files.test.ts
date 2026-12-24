import { expect, it } from 'vitest';
import { saveTextFile } from '../storage/files.native';
import { device } from './device';

it('shares an export only after the whole file is written', async () => {
  await saveTextFile('backup.json', 'x'.repeat(1000), 'application/json');
  expect(device.shared).toEqual(['x'.repeat(1000)]);
});

it('reports a full disk instead of sharing an empty file', async () => {
  device.shared.length = 0;
  device.diskFull = true;
  await expect(saveTextFile('backup.json', 'x', 'application/json')).rejects.toThrow('No space left');
  expect(device.shared).toEqual([]);
});
