import { ext } from './api';

// Isolated-world relay: forwards the MAIN-world adapter's nonced chunks to the background worker and acks each one.
const w = window as unknown as { __scrosyncRelay?: boolean };
if (!w.__scrosyncRelay) {
  w.__scrosyncRelay = true;
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.origin !== location.origin || typeof e.data?.__scrosync !== 'string') return;
    const { __scrosync: nonce, seq, items } = e.data as { __scrosync: string; seq: number; items: unknown[] };
    void ext.runtime
      .sendMessage({ __scrosync: true, nonce, items })
      .catch(() => undefined)
      .finally(() => window.postMessage({ __scrosyncAck: nonce, seq }, location.origin));
  });
}
