import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { timeZone, useServices } from '@/storage/ServicesProvider';
import { connectedProviders, syncProvider } from './sync';

// Why: foreground only — the server lease enforces the real 6–12 h cooldown, the 60-min local throttle only avoids a lease call on every foreground.
const THROTTLE_MS = 60 * 60 * 1000;

/** One pass at a time, one provider at a time, in granted order. Failing services are skipped, never fatal. */
export function useAutoSvodSync(): void {
  const s = useServices();
  const running = useRef(false);
  const again = useRef(false);
  const latest = useRef(s);
  useEffect(() => {
    latest.current = s;
  });
  const signedIn = s.signedIn;

  useEffect(() => {
    if (!signedIn) return;
    const pass = async () => {
      if (running.current) {
        again.current = true; // for example: another account signed in while the pass of the earlier one ends
        return;
      }
      running.current = true;
      try {
        const cur = latest.current;
        if (!cur.signedIn) return;
        for (const id of await connectedProviders(cur)) {
          try {
            const raw = await cur.store.getMeta(`svod:${id}`);
            let meta: { at?: string; status?: string } | null = null;
            try {
              meta = raw ? JSON.parse(raw) : null;
            } catch {
              meta = null;
            }
            // The user must act: Home shows a banner instead.
            if (meta?.status === 'NEEDS_REAUTH' || meta?.status === 'SCHEMA_DRIFT_PAUSED') continue;
            if (meta?.at && Date.now() - new Date(meta.at).getTime() < THROTTLE_MS) continue;
            await syncProvider(cur, id, timeZone);
          } catch {
            // one failing service must not stop the others
          }
        }
      } finally {
        running.current = false;
        if (again.current) {
          again.current = false;
          void pass();
        }
      }
    };
    void pass();
    const app = AppState.addEventListener('change', (state) => state === 'active' && void pass());
    return () => app.remove();
  }, [signedIn]);
}
