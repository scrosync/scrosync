# Streaming services (SVOD)

StreamSync reads your watch history from commercial streaming services **inside your own signed-in session**, never
from the server (invariant 1). The same adapter bundle (`packages/adapters`, built to `dist/adapters.iife.js`) runs on
both clients:

| Client | Where the adapter runs | How results come back |
| --- | --- | --- |
| iOS / Android | One hidden 1×1 px WebView (`apps/app/bridge/SvodHost.native.tsx`), foreground only, one provider at a time, 45 s watchdog | `window.ReactNativeWebView.postMessage`, 50-item chunks keyed by invocation id |
| Web | A real provider tab, via the companion MV3 extension (`apps/extension`) for Chrome, Firefox and Safari, `world: 'MAIN'` | Nonced `window.postMessage` → isolated relay → background worker → app port (Chrome external port; Firefox/Safari content-script bridge) |

Every request goes through the read-only guard (allowlisted paths only, no login/account/billing/DRM, no mutations, no
header overrides), the request budget (2 requests incremental, 5 pages per backfill session, 3–7 s apart) and the
zero-retry circuit breaker. Results are matched to TMDB/IMDb by `packages/resolver` and stored like any other play.

## Status

| Provider | Adapter | Verified |
| --- | --- | --- |
| Netflix | Tier 1: watch history via the page's persisted GraphQL query `ViewingHistoryPaginated` (exact last-watched time, 20 per page). No progress (every entry counts as completed), no My List | **Yes** (2026-12-04) — `netflix.json` sanitized capture of `/settings/viewed`; live incremental run: 2 requests, 40 items, no drift. Named seasons (not "Season N") leave the season unknown for the resolver. |
| Prime Video | Tier 1: watch history. Page 1 is read from the page's own hydration JSON (`dv-web-page-hydration-data`, zero requests); later pages from `/api/getWatchHistorySettingsPage` with the page's `nextToken`. Regional `/region/xx` and Amazon `/gp/video` prefixes kept. Exact play times; no progress (every entry counts as completed); live and other non-video entries skipped | **Yes** (2026-12-13) — `primevideo.json` (captured shape, synthetic values); live incremental run on desktop: 2 requests, 74 items, no drift. |
| JioHotstar | Tier 2: Continue Watching tray (`CWTrayWidget` via `/api/internal/bff/v2/pages/…/widgets/…`), headers built in-page from the site's own cookies (`sessionUserUP`, `userCountryCode`); exact last-watched times from the cards; live, sport and clips ignored. The profile picker counts as no active profile | **Yes** (2026-12-13) — `jiohotstar.json` (three days, captured shape, synthetic values); live run on desktop: 1 request, 7 items, no drift. |
| Disney+ | Tier 2: Continue Watching rail diff; live, sport and extras ignored | **No** — `disneyplus.synthetic.json`; endpoint is a placeholder. In India `disneyplus.com` redirects to JioHotstar, so it could not be captured there; use JioHotstar. |
| Crunchyroll | Tier 1: watch history; one in-page token mint (`/auth/v1/token`, `grant_type=etp_rt_cookie` with the page's own `device_id` cookie and `device_type=StreamSync`), then `/content/v2/{account}/watch-history` pages (100 per page) following the page's opaque cursor. The checkpoint stores only that cursor. The displayed episode number is used as an absolute number in season 1 or when it runs ahead of the in-season position; otherwise the resolver matches by episode title. Entries whose title left the catalog are skipped. The page exposes no profile id, so profiles of one account share a checkpoint | **Yes** (2026-12-13) — `crunchyroll.json` (captured shape, synthetic values); live incremental run on desktop: 2 requests, 99 items, no drift. |
| YouTube | Reads `ytInitialData` already on the History page (`lockupViewModel` tiles, zero requests); Shorts (≤ 60 s) and previews (< 15 %) dropped; day precision from section headers | **Yes** (2026-12-13) — `youtube.json` (captured shape, synthetic values); live run on desktop: 0 requests, 16 items. |
| Apple TV+ | Tier 2: Up Next shelf (`/api/uts/v3/shelves/uts.col.ChannelUpNext…`) with the page's own MusicKit developer and user tokens; exact last-played time and progress from each item's play event | **Yes** (2026-12-13) — `appletv.json` (captured shape, synthetic values); live run on desktop: 1 request, 7 items, no drift. The run waits up to 5 s for MusicKit to finish signing in. |
| SonyLIV, ZEE5, Max | Generic Tier 2 rail adapter | **No** — no fixture; endpoints are placeholders. A capture plus a mapper is needed before use. |

Request paths and profile globals live in `packages/adapters/src/provider-config.json` (`endpoints`, `profile`), so a
capture usually means a config change, not code.

Tier 2 rules (a play is dated the day of the sync unless the rail carries the provider's own last-watched time, as JioHotstar and Apple TV+ do): present at ≥ 85 % → completed (once);
vanished after 70–84 % → completed (inferred); series moved to the next episode → the previous one completed
(inferred) unless it was already completed; vanished below 20 % → dismissed.

An unverified adapter shows an “Unverified” chip in the app. If the real response differs, the run stops with
`SCHEMA_DRIFT_PAUSED` instead of guessing.

## Using it

**Mobile:** More → Streaming services → Sign in (log in, pick your profile, tap Done) → Sync now.
Disconnect clears the app browser's cookies, which signs out of every connected service.

**Web (Chrome / Chromium):**

1. `pnpm --filter @stream-sync/adapters build && STREAMSYNC_ORIGINS=https://your.streamsync.host pnpm --filter @stream-sync/extension build:chrome`
2. Chrome → `chrome://extensions` → Developer mode → Load unpacked → `apps/extension/dist`.
3. Copy the extension ID into the web app's build env: `EXPO_PUBLIC_EXTENSION_ID=<id>`.
4. Sign in to the streaming service in a normal tab. In StreamSync: Streaming services → Grant access (opens the
   extension's options page; click Allow) → Sync now.

**Web (Firefox 142+ on desktop):**

1. `pnpm --filter @stream-sync/adapters build && STREAMSYNC_ORIGINS=https://your.streamsync.host pnpm --filter @stream-sync/extension build:firefox`
2. Firefox → `about:debugging` → This Firefox → Load Temporary Add-on → `apps/extension/dist-firefox/manifest.json`
   (or `npx web-ext run --source-dir apps/extension/dist-firefox`).
3. No `EXPO_PUBLIC_EXTENSION_ID` needed: Firefox has no `externally_connectable` for web pages, so a content script
   bridges the StreamSync page to the background event page.
4. Sign in to the streaming service in a normal tab. In StreamSync: Streaming services → Grant access → Allow access
   on the extension options page that opens → Sync now.

**Web (Safari 17+ on macOS):**

1. `pnpm --filter @stream-sync/adapters build && STREAMSYNC_ORIGINS=https://your.streamsync.host pnpm --filter @stream-sync/extension safari:project`
   (builds `dist-safari/` and converts it to `apps/extension/safari/StreamSync/StreamSync.xcodeproj`).
2. Open the Xcode project, choose your development team/signing, and run the StreamSync app once to register the
   extension. For an unsigned local build: `xcodebuild -project StreamSync.xcodeproj -scheme StreamSync -configuration Release -derivedDataPath derived CODE_SIGNING_ALLOWED=NO build`.
3. Safari → Settings → Extensions → enable **StreamSync Companion**. Use the extension's own options page (or grant
   access from StreamSync's Streaming services screen) to allow provider sites.
4. Safari uses the same content-script bridge as Firefox, so no `EXPO_PUBLIC_EXTENSION_ID` is needed. The adapter runs
   in a provider tab via `world: 'MAIN'` (Safari 17+).

The extension reuses an open provider tab only when it is not playing anything; otherwise it opens a muted background
tab and closes it when the run ends. Lint the Firefox build with `npx web-ext lint --source-dir apps/extension/dist-firefox`.

## Title matching

`packages/resolver`: local mappings → the server's shared catalog → TMDB search (en-US, then en-IN, hi-IN, kn-IN,
ta-IN). Score = title 0.5 + year ±1 0.3 + type 0.2 (renormalised when the provider gives no year).
≥ 0.85 is accepted; 0.60–0.84 goes to the Match Review inbox (More → Match review: pick one of the top 3, or keep the
raw title); below that the play is kept with its raw title.

In Strict E2EE the server is never asked: add your own TMDB read access token under Settings → Title matching, or
plays stay unmatched.

YouTube's Data API has not exposed watch history since 2016, so there is no OAuth path; the adapter needs the
signed-in History page, like the other services.

More → Diagnostics → *Export debug report* saves the last run status and the schema-drift shape for each service: key paths,
types and validation messages only, no titles, ids, cookies or tokens. Attach it to a bug report about drift.

## Verifying an adapter against the real service (manual, needs you)

This is never automated. Per `.opencode/AGENTS.md`: one OpenCode Browse session restricted to the provider's domain,
you sign in yourself (`browse handoff`), one HAR of the viewing-activity page to `.tmp/raw.har`, then
`pnpm sanitize-har .tmp/raw.har packages/adapters/__fixtures__/netflix.json` (it deletes the raw HAR), and all further
work runs offline against that fixture.

## Tests

- `packages/adapters`: guard, FSM, budgets, rail diff, sanitizer, bundle, every adapter against its synthetic fixture.
- `packages/resolver`: scoring, tiers, episode matching, ingest, Trakt/Letterboxd/IMDb/JSON importers; `STREAMSYNC_E2E_URL=http://localhost:8080`
  (`./gradlew bootTestRun`) adds the cross-device test: sync on one device → `SKIP_COOLDOWN` + pull on the other →
  Stremio Continue Watching / Watchlist catalogs.
- `apps/extension`: background worker against a fake `chrome` (tab reuse, muted tab cleanup, nonce relay, watchdog,
  restart sweep, app content-script bridge origin checks); `web-ext lint` for the Firefox manifest.
