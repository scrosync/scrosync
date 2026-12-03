import type { Adapter } from './runner';

/** Adapters compiled into the bundle. Provider modules add themselves here (M5+). */
export const registry = new Map<string, Adapter>();
