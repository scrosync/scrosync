import { useEffect, useState, type ReactNode } from 'react';
import { usePathname, useRouter } from 'expo-router';
import { hostedGateAction } from '@/lib/hostedGate';
import { localApiKeys } from '@/storage/metadataKeys';
import { useLive, useServices } from '@/storage/ServicesProvider';

/**
 * Hosted ScroSync is bring-your-own-key: every hosted account must save its own TMDB token.
 * Self-hosted deployments do not expose billing and remain free to use the keyless fallback.
 */
export function HostedTmdbGate({ children }: { children: ReactNode }) {
  const s = useServices();
  const router = useRouter();
  const pathname = usePathname();
  const hosted = useLive((x) => x.store.getMeta('hosted'));
  const version = useLive((x) => x.store.getMeta('metadataKeysVersion'));
  const [hasToken, setHasToken] = useState<boolean | null>(null);

  useEffect(() => {
    if (!s.signedIn) setHasToken(null);
  }, [s.signedIn]);

  useEffect(() => {
    let alive = true;
    void localApiKeys()
      .then((k) => {
        if (alive) setHasToken(!!k.tmdbToken);
      })
      .catch(() => {
        if (alive) setHasToken(false);
      });
    return () => {
      alive = false;
    };
  }, [version, hosted, s.signedIn]);

  const action = hostedGateAction({ signedIn: s.signedIn, hosted, hasToken, pathname });
  useEffect(() => {
    if (action === 'connect') router.replace('/connect-tmdb');
    else if (action === 'home') router.replace('/');
  }, [action, router]);

  if (action !== 'allow') return null;
  return <>{children}</>;
}
