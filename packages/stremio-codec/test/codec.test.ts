import { describe, expect, it } from 'vitest';
import { decode, empty, encode, withWatched } from '../src';

// Same fixture as WatchedBitFieldTest.java: videos 1 and 3 of 4 watched, anchored at video 3.
const VIDEOS = ['tt1:1:1', 'tt1:1:2', 'tt1:1:3', 'tt1:1:4'];
const FIXTURE = 'tt1:1:3:3:eJxjBQAABgAG';

describe('Stremio watched bitfield', () => {
  it('decodes from the right because video ids contain colons', () => {
    expect(decode(FIXTURE, VIDEOS)?.bits).toEqual([true, false, true, false]);
  });

  it('realigns when an episode was inserted before the anchor', () => {
    expect(decode(FIXTURE, ['tt1:0:1', ...VIDEOS])?.bits).toEqual([false, true, false, true, false]);
  });

  it('refuses to guess when the anchor is gone or the string is malformed', () => {
    expect(decode(FIXTURE, ['tt1:1:1', 'tt1:1:2'])).toBeNull();
    expect(decode('garbage', VIDEOS)).toBeNull();
    expect(decode('tt1:1:3:3:!!notbase64', VIDEOS)).toBeNull();
  });

  it('encodes anchored on the last watched video and round-trips', () => {
    const bf = withWatched(decode(FIXTURE, VIDEOS)!, 'tt1:1:4');
    const s = encode(bf);
    expect(s.startsWith('tt1:1:4:4:')).toBe(true);
    expect(decode(s, VIDEOS)?.bits).toEqual([true, false, true, true]);
    expect(decode(encode(empty(VIDEOS)), VIDEOS)?.bits).toEqual([false, false, false, false]);
  });
});
