/** A free title database (Wikidata) is rate limiting this device, failing or unreachable. */
export class MetadataUnavailableError extends Error {
  override readonly name = 'MetadataUnavailableError';
  constructor(readonly retryMs: number) {
    super('The free title databases are busy right now. Try again in a few minutes, or add a free TMDB token in Settings.');
  }
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Runs a title lookup and waits out a busy database: as long as the server asked for, doubling when it keeps refusing.
 * Gives up when a wait would be longer than maxWaitMs, so a person at the search box is not left hanging.
 */
export async function patiently<T>(lookup: () => Promise<T>, o: { tries: number; maxWaitMs: number; wait?: (ms: number) => Promise<void> }): Promise<T> {
  for (let n = 0; ; n++) {
    try {
      return await lookup();
    } catch (e) {
      if (!(e instanceof MetadataUnavailableError) || n + 1 >= o.tries) throw e;
      const ms = Math.max(e.retryMs, n === 0 ? 0 : 5000 * 2 ** n);
      if (ms > o.maxWaitMs) throw e;
      await (o.wait ?? sleep)(ms);
    }
  }
}
