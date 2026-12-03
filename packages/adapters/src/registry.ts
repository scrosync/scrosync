import { netflix } from './providers/netflix';
import { primevideo } from './providers/primevideo';
import { disneyplus, jiohotstar } from './providers/tier2';
import type { Adapter } from './runner';

/** Adapters compiled into the in-page bundle. */
export const registry = new Map<string, Adapter>([netflix, primevideo, jiohotstar, disneyplus].map((a) => [a.provider, a]));
