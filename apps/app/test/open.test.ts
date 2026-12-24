import { afterEach, expect, it, vi } from 'vitest';
import { AlreadyOpenError } from '../storage/driver';
import { createServices } from '../storage/services';
import { device } from './device';

afterEach(() => vi.useRealTimers());

/** Opens the library while the driver waits for another tab to let go of the file. */
async function open() {
  vi.useFakeTimers();
  const result = createServices().then(() => 'open' as const, (e: unknown) => e);
  await vi.advanceTimersByTimeAsync(5000);
  return result;
}

it('says that another tab has the library, and opens it on a later try', async () => {
  device.openError = new Error('NoModificationAllowedError: Access Handles cannot be created if there is another open Access Handle');
  expect(await open()).toBeInstanceOf(AlreadyOpenError);
  device.openError = null;
  expect(await open()).toBe('open');
});
