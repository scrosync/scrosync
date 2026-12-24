import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSyncQueue } from '../storage/syncQueue';

const MIN = 60_000;
let result: string | null; // what the next sync ends with: an error code, or null when it worked
let pending: number;
let took: number;
let starts: number[]; // seconds since the test began
let queue: ReturnType<typeof createSyncQueue>;

beforeEach(() => {
  vi.useFakeTimers();
  const began = Date.now();
  result = null;
  pending = 0;
  took = 0;
  starts = [];
  queue = createSyncQueue(
    async () => {
      starts.push((Date.now() - began) / 1000);
      if (result == null) pending = 0;
      if (took) await new Promise((r) => setTimeout(r, took));
      if (result != null) queue.changed(); // saving the error code writes to the store
      return result;
    },
    async () => pending,
  );
});
afterEach(() => {
  queue.close();
  vi.useRealTimers();
});
const write = () => {
  pending++;
  queue.changed();
};

it('sends a local change after 3 seconds of quiet, and nothing when there is none', async () => {
  write();
  await vi.advanceTimersByTimeAsync(2000);
  write();
  await vi.advanceTimersByTimeAsync(2999);
  expect(starts).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(starts).toEqual([5]);
  queue.changed();
  await vi.advanceTimersByTimeAsync(60 * MIN);
  expect(starts).toEqual([5]);
});

it('waits longer after every failure, up to 15 minutes, and starts small again after a success', async () => {
  result = ''; // the error page of a proxy carries no code
  write();
  await vi.advanceTimersByTimeAsync(60 * MIN);
  expect(starts.slice(0, 6)).toEqual([3, 13, 33, 73, 153, 313]);
  expect(starts).toHaveLength(10);
  result = null;
  await vi.advanceTimersByTimeAsync(15 * MIN);
  expect(starts).toHaveLength(11);

  starts.length = 0;
  result = 'SERVER_DOWN';
  write();
  await vi.advanceTimersByTimeAsync(13_000);
  expect(starts).toHaveLength(2);
});

it('a new change neither shortens nor stretches the wait after a failure', async () => {
  result = 'SERVER_DOWN';
  write();
  await vi.advanceTimersByTimeAsync(3000);
  for (let i = 0; i < 9; i++) {
    await vi.advanceTimersByTimeAsync(1000);
    write();
  }
  await vi.advanceTimersByTimeAsync(1000);
  expect(starts).toEqual([3, 13]);
});

it('a change made after the retries ran dry is still sent', async () => {
  result = 'SERVER_DOWN';
  void queue.now();
  await vi.advanceTimersByTimeAsync(60 * MIN);
  expect(starts).toEqual([0]);
  result = null;
  write();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(starts).toEqual([0, 3610]);
});

it('coming back to the app or pulling to refresh syncs at once and resets the wait', async () => {
  result = 'SERVER_DOWN';
  write();
  await vi.advanceTimersByTimeAsync(74_000);
  expect(starts).toEqual([3, 13, 33, 73]);
  void queue.now();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(starts).toEqual([3, 13, 33, 73, 74, 84]);
});

it('stops when the plan ended, until the user comes back or refreshes', async () => {
  result = 'BILLING_REQUIRED';
  write();
  await vi.advanceTimersByTimeAsync(60 * MIN);
  write();
  await vi.advanceTimersByTimeAsync(60 * MIN);
  expect(starts).toEqual([3]);
  result = null;
  void queue.now();
  await vi.advanceTimersByTimeAsync(0);
  expect(starts).toHaveLength(2);
  write();
  await vi.advanceTimersByTimeAsync(3000);
  expect(starts).toHaveLength(3);
});

it('sends a change made during a sync, and repeats a sync asked for meanwhile', async () => {
  took = 20_000;
  void queue.now();
  await vi.advanceTimersByTimeAsync(10_000);
  write();
  await vi.advanceTimersByTimeAsync(14_000);
  expect(starts).toEqual([0, 23]);

  void queue.now(); // for example: the passphrase was entered while a sync was running
  await vi.advanceTimersByTimeAsync(20_000);
  expect(starts).toEqual([0, 23, 43]);
});

it('does nothing after it is closed', async () => {
  write();
  queue.close();
  await vi.advanceTimersByTimeAsync(60 * MIN);
  took = 1000;
  void queue.now();
  expect(starts).toEqual([]);
});
