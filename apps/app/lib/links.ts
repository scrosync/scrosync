/** Set by builds that have a sponsors page; the rows that link to it are hidden otherwise. */
export const SPONSORS_URL = process.env.EXPO_PUBLIC_GITHUB_SPONSORS_URL || null;
/** Store page of the browser extension, for the web app. */
export const EXTENSION_URL = process.env.EXPO_PUBLIC_EXTENSION_URL || null;
/** Source of the code this build runs (GNU AGPL section 13). A server running changed code must point this at its own source. */
export const SOURCE_URL = process.env.EXPO_PUBLIC_SOURCE_URL || 'https://github.com/scrosync/scrosync';
