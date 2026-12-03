import config from '@stream-sync/adapters/provider-config.json';

export interface Provider {
  name: string;
  hosts: string[];
  startUrl: string;
}

export const PROVIDERS: Record<string, Provider> = config.providers;
/** Host permission patterns for one provider; requested one provider at a time from the options page. */
export const originsOf = (p: Provider) => p.hosts.map((h) => `https://${h}/*`);
