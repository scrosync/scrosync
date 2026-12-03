import { netflix } from './providers/netflix';
import type { Adapter } from './runner';

/** Adapters compiled into the in-page bundle. */
export const registry = new Map<string, Adapter>([netflix].map((a) => [a.provider, a]));
