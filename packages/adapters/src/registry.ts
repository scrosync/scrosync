import { crunchyroll } from './providers/crunchyroll';
import { netflix } from './providers/netflix';
import { primevideo } from './providers/primevideo';
import { appletv, disneyplus, jiohotstar, max, sonyliv, zee5 } from './providers/tier2';
import { youtube } from './providers/youtube';
import type { Adapter } from './runner';

/** Adapters compiled into the in-page bundle. */
export const registry = new Map<string, Adapter>(
  [netflix, primevideo, crunchyroll, youtube, jiohotstar, disneyplus, sonyliv, zee5, max, appletv].map((a) => [a.provider, a]),
);
