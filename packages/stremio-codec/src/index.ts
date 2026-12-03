import { unzlibSync, zlibSync } from 'fflate';
import { fromBase64, toBase64 } from '@stream-sync/core';

/**
 * Stremio's per-series watched flags (libraryItem.state.watched): "{anchorVideoId}:{anchorLength}:{base64(zlib(bits))}".
 * Bit i (LSB-first within each byte) is the i-th video of the series. The anchor realigns bits when videos were
 * inserted before it since; video ids contain colons, so parse from the right. Twin of WatchedBitField.java.
 */
export interface WatchedBitField {
  videoIds: string[];
  bits: boolean[];
}

/** null when the string is malformed or its anchor is not in videoIds (alignment unknown: never guess). */
export function decode(serialized: string, videoIds: string[]): WatchedBitField | null {
  const last = serialized.lastIndexOf(':');
  const prev = last <= 0 ? -1 : serialized.lastIndexOf(':', last - 1);
  if (prev <= 0) return null;
  const anchor = serialized.slice(0, prev);
  const anchorLength = Number(serialized.slice(prev + 1, last));
  let packed: Uint8Array;
  try {
    packed = unzlibSync(fromBase64(serialized.slice(last + 1)));
  } catch {
    return null;
  }
  const index = videoIds.indexOf(anchor);
  if (!Number.isInteger(anchorLength) || index < 0 || videoIds.lastIndexOf(anchor) !== index) return null;
  const offset = anchorLength - index - 1;
  const bits = videoIds.map((_, i) => {
    const j = i + offset;
    return j >= 0 && j >> 3 < packed.length && ((packed[j >> 3]! >> (j & 7)) & 1) === 1;
  });
  return { videoIds, bits };
}

export const empty = (videoIds: string[]): WatchedBitField => ({ videoIds, bits: videoIds.map(() => false) });

export const isWatched = (bf: WatchedBitField, videoId: string): boolean => bf.bits[bf.videoIds.indexOf(videoId)] === true;

export function withWatched(bf: WatchedBitField, videoId: string, watched = true): WatchedBitField {
  const i = bf.videoIds.indexOf(videoId);
  if (i < 0) return bf;
  const bits = [...bf.bits];
  bits[i] = watched;
  return { videoIds: bf.videoIds, bits };
}

export function encode(bf: WatchedBitField): string {
  const packed = new Uint8Array((bf.bits.length + 7) >> 3);
  let lastWatched = 0;
  bf.bits.forEach((b, i) => {
    if (!b) return;
    packed[i >> 3]! |= 1 << (i & 7);
    lastWatched = i;
  });
  return `${bf.videoIds[lastWatched] ?? 'undefined'}:${lastWatched + 1}:${toBase64(zlibSync(packed))}`;
}
