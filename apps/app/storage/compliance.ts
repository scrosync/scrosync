import { Image } from 'expo-image';
import type { Services } from './services';

const DAY = 24 * 60 * 60 * 1000;
/** TMDB API terms: metadata may not be cached for longer than 6 months. */
export const METADATA_MAX_AGE_MS = 180 * DAY;
/** Clear the display image cache well inside the 6-month TMDB limit. */
export const IMAGE_CACHE_MAX_AGE_MS = 30 * DAY;
const IMAGE_CACHE_CLEARED_AT = 'imageCacheClearedAt';

/** Clears expo-image memory and disk caches; best effort on platforms without a disk cache (web). */
export async function clearImageCache(): Promise<void> {
  await Promise.allSettled([Image.clearMemoryCache(), Image.clearDiskCache()]);
}

/** Purges stale TMDB metadata and periodically clears cached artwork. */
export async function maintainLocalCache(s: Services, now = Date.now()): Promise<void> {
  await s.store.purgeMetadataCache(METADATA_MAX_AGE_MS, now);
  const last = await s.store.getMeta(IMAGE_CACHE_CLEARED_AT);
  const parsed = last ? Date.parse(last) : NaN;
  // Also clears caches left by older app versions that had no timestamp.
  if (!Number.isFinite(parsed) || now - parsed >= IMAGE_CACHE_MAX_AGE_MS) {
    await clearImageCache();
    await s.store.setMeta(IMAGE_CACHE_CLEARED_AT, new Date(now).toISOString());
  }
}
