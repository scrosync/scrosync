import { ext } from './api';

// Isolated-world relay: forwards the MAIN-world adapter's nonced chunks to the background worker and acks each one.
const w = window as unknown as { __streamsyncRelay?: boolean };
if (!w.__streamsyncRelay) {
  w.__streamsyncRelay = true;
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.origin !== location.origin || typeof e.data?.__streamsync !== 'string') return;
    const { __streamsync: nonce, seq, items } = e.data as { __streamsync: string; seq: number; items: unknown[] };
    void ext.runtime
      .sendMessage({ __streamsync: true, nonce, items })
      .catch(() => undefined)
      .finally(() => window.postMessage({ __streamsyncAck: nonce, seq }, location.origin));
  });
}
