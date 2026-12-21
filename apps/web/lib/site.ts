export const DOCS_URL = process.env.NEXT_PUBLIC_DOCS_URL ?? '/docs';
export const GITHUB_URL = 'https://github.com/scrosync/scrosync';

export const services = [
  'Netflix',
  'Prime Video',
  'JioHotstar',
  'Apple TV+',
  'SonyLIV',
  'ZEE5',
  'Crunchyroll',
  'YouTube',
];

export const players = [
  'Stremio',
  'Jellyfin',
  'Plex',
  'Emby',
  'Trakt',
  'SIMKL',
  'AniList',
  'Kodi',
  'mpv',
];

export const SPONSORS_URL = process.env.NEXT_PUBLIC_GITHUB_SPONSORS_URL ?? 'https://github.com/sponsors/scrosync';
export const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? '/login';
export const SELF_HOSTED_DOCS_URL = `${DOCS_URL.replace(/\/$/, '')}/self-hosting`;
