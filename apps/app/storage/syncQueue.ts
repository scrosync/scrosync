const WRITE_MS = 3_000;
const RETRY_MS = 10_000;
const MAX_RETRY_MS = 15 * 60_000;

/**
 * Decides when to sync: at once when asked, a moment after local changes, and after a failure with doubling waits.
 * `run` ends with an error code, or null when it worked. `pending` counts changes that wait to be sent.
 */
export function createSyncQueue(run: () => Promise<string | null>, pending: () => Promise<number>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let again = false;
  let failures = 0;
  let stopped = false;
  let closed = false;

  const start = async () => {
    clearTimeout(timer);
    timer = undefined;
    running = true;
    do {
      again = false;
      const error = await run();
      failures = error === null ? 0 : failures + 1;
      // Trying again cannot bring a plan back; the user can.
      stopped = error === 'BILLING_REQUIRED';
    } while (again && !closed);
    running = false;
    arm();
  };

  const arm = () => {
    if (closed || stopped) return;
    clearTimeout(timer);
    timer = setTimeout(
      () => {
        timer = undefined;
        void pending().then((n) => {
          if (n > 0 && !running && !closed) void start();
        });
      },
      failures ? Math.min(RETRY_MS * 2 ** (failures - 1), MAX_RETRY_MS) : WRITE_MS,
    );
  };

  return {
    /** Launch, back in the foreground, pull to refresh. Ends with the sync, or at once when one is running: that one then runs again. */
    async now() {
      if (closed) return;
      failures = 0;
      stopped = false;
      if (running) again = true;
      else await start();
    },
    /** The store changed. While a sync runs or a retry is waiting there is nothing to add: both look at the outbox. */
    changed() {
      if (running || (failures && timer)) return;
      arm();
    },
    close() {
      closed = true;
      clearTimeout(timer);
    },
  };
}
