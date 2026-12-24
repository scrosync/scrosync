import config from '@scrosync/adapters/provider-config.json';

export interface Provider {
  name: string;
  hosts: string[];
  startUrl: string;
}

/** Only services whose adapter was checked against the real site; the manifest asks for the same ones. */
export const PROVIDERS: Record<string, Provider> = Object.fromEntries(Object.entries(config.providers).filter(([, p]) => p.verified));
/** Host permission patterns for one provider; requested one provider at a time from the options page. */
export const originsOf = (p: Provider) => p.hosts.map((h) => `https://${h}/*`);
