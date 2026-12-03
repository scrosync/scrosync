# Streaming services (SVOD)

StreamSync reads your watch history from commercial streaming services **inside your own signed-in session**, never
from the server (invariant 1). The same adapter bundle (`packages/adapters`, built to `dist/adapters.iife.js`) runs on
both clients:

| Client | Where the adapter runs | How results come back |
| --- | --- | --- |
| iOS / Android | One hidden 1×1 px WebView (`apps/app/bridge/SvodHost.native.tsx`), foreground only, one provider at a time, 45 s watchdog | `window.ReactNativeWebView.postMessage`, 50-item chunks keyed by invocation id |
| Web | A real provider tab, via the companion MV3 extension (`apps/extension`), `world: 'MAIN'` | Nonced `window.postMessage` → isolated relay → service worker → app port |

Every request goes through the read-only guard (allowlisted paths only, no login/account/billing/DRM, no mutations, no
header overrides), the request budget (2 requests incremental, 5 pages per backfill session, 3–7 s apart) and the
zero-retry circuit breaker. Results are matched to TMDB/IMDb by `packages/resolver` and stored like any other play.

## Status

| Provider | Adapter | Verified |
| --- | --- | --- |
| Netflix | Viewing activity (day precision) + My List | **No** — built against `packages/adapters/__fixtures__/netflix.synthetic.json`, a hand-written fixture. The My List endpoint is a placeholder until a capture shows the real one. |

An unverified adapter shows an “Unverified” chip in the app. If the real response differs, the run stops with
`SCHEMA_DRIFT_PAUSED` instead of guessing.

## Using it

**Mobile:** More → Streaming services → Sign in (log in, pick your profile, tap Done) → Sync now.
Disconnect clears the app browser's cookies, which signs out of every connected service.

**Web:**

1. `pnpm --filter @stream-sync/adapters build && STREAMSYNC_ORIGINS=https://your.streamsync.host pnpm --filter @stream-sync/extension build`
2. Chrome → `chrome://extensions` → Developer mode → Load unpacked → `apps/extension/dist`.
3. Copy the extension ID into the web app's build env: `EXPO_PUBLIC_EXTENSION_ID=<id>`.
4. Sign in to the streaming service in a normal tab. In StreamSync: Streaming services → Grant access (opens the
   extension's options page; click Allow) → Sync now.

The extension reuses an open provider tab only when it is not playing anything; otherwise it opens a muted background
tab and closes it when the run ends.

## Title matching

`packages/resolver`: local mappings → the server's shared catalog → TMDB search (en-US, then en-IN, hi-IN, kn-IN,
ta-IN). Score = title 0.5 + year ±1 0.3 + type 0.2 (renormalised when the provider gives no year).
≥ 0.85 is accepted; 0.60–0.84 goes to the Match Review inbox; below that the play is kept with its raw title.

In Strict E2EE the server is never asked: add your own TMDB read access token under Settings → Title matching, or
plays stay unmatched.

## Verifying an adapter against the real service (manual, needs you)

This is never automated. Per `.opencode/AGENTS.md`: one OpenCode Browse session restricted to the provider's domain,
you sign in yourself (`browse handoff`), one HAR of the viewing-activity page to `.tmp/raw.har`, then
`pnpm sanitize-har .tmp/raw.har packages/adapters/__fixtures__/netflix.json` (it deletes the raw HAR), and all further
work runs offline against that fixture.

## Tests

- `packages/adapters`: guard, FSM, budgets, rail diff, sanitizer, bundle, Netflix (synthetic).
- `packages/resolver`: scoring, tiers, episode matching, ingest; `STREAMSYNC_E2E_URL=http://localhost:8080`
  (`./gradlew bootTestRun`) adds the cross-device test: sync on one device → `SKIP_COOLDOWN` + pull on the other →
  Stremio Continue Watching / Watchlist catalogs.
- `apps/extension`: service worker against a fake `chrome` (tab reuse, muted tab cleanup, nonce relay, watchdog,
  restart sweep).
