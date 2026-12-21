# Mobile E2E tests (Maestro)

UI flows for the native app live in `apps/app/.maestro/`. The runner script creates a fresh account through the
app UI, seeds a small library for it over the sync API, and runs the signed-in flows in order against the installed
app on a simulator or emulator.

## Prerequisites

1. **Maestro** (`~/.maestro/bin/maestro`, or set `MAESTRO_BIN`):

   ```sh
   curl -Ls "https://get.maestro.mobile.dev" | bash
   ```

2. **StreamSync server** reachable from the app. For a throwaway local server:

   ```sh
   cd apps/server && ./gradlew bootTestRun
   ```

   Or run the stack with `docker compose up -d --build`. The runner does not clean up accounts, so use a test
   server/database.

3. **Metro** running with the app installed in a debug build:

   ```sh
   pnpm --filter @stream-sync/app start
   ```

   Build/install once on the target platform:

   ```sh
   pnpm --filter @stream-sync/app exec expo run:ios --device "iPhone 18 Pro" --no-bundler
   pnpm --filter @stream-sync/app exec expo run:android --no-bundler   # with a booted emulator
   ```

   Native code changes need a rebuild; JS-only changes are picked up by Metro. `android/` and `ios/` are generated
   locally and ignored by git.

## Run

```sh
pnpm --filter @stream-sync/app e2e:ios
pnpm --filter @stream-sync/app e2e:android
pnpm --filter @stream-sync/app e2e:mobile -- --device <udid-or-serial>
```

Defaults:

| Target | App server URL | Runner API URL |
| --- | --- | --- |
| iOS simulator | `http://localhost:8080` | `http://localhost:8080` |
| Android emulator | `http://10.0.2.2:8080` | `http://127.0.0.1:8080` |

Override with `--server-url` / `E2E_SERVER_URL` (device-reachable URL) and `--api-url` / `E2E_API_URL`
(host-reachable URL). Use `--device` or `MAESTRO_DEVICE_ID` when more than one simulator/emulator is booted.
`E2E_EMAIL` and `E2E_PASSWORD` override the generated test account and default password.

If an Android emulator cannot reach `10.0.2.2` (host VPN or emulator network setup), forward the port with
`adb reverse tcp:8080 tcp:8080` and run
`pnpm --filter @stream-sync/app e2e:android -- --server-url http://localhost:8080 --api-url http://localhost:8080`.

For a release-mode Android check without Metro, build and install with
`cd apps/app/android && ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a`, then
`adb install -r app/build/outputs/apk/release/app-release.apk`. The release rules needed by
`expo-background-task` (R8/Room/WorkManager) and cleartext self-hosted server URLs are configured in `app.json`
through `expo-build-properties`.

## What runs

1. **Onboarding** (`onboarding/01-first-run.yaml`): clears app state, sets the server URL under Advanced, creates a
   new account, walks Privacy → Connect services (skip) → Import history (finish) → first sync → empty Home.
2. **Seeding** (`scripts/e2e-mobile.mjs`): logs into the new account over HTTP and pushes a small library (two
   movies, two shows, watch events, a manual list).
3. **Signed-in flows** (`flows/`):
   - `02-home-library.yaml` — Continue hero, Shows/Movies/Lists tabs, list detail, title detail, Add-to-list sheet.
   - `03-settings-search.yaml` — You, Stats, Settings Light/Dark/System appearance, Search empty state.
   - `04-logout-login.yaml` — signs out from Settings and signs back in with the same account.

`apps/app/.maestro/config.yaml` lists the signed-in flow order for direct `maestro test --config` runs.

## Notes

- Flows assert structure, not provider metadata. Keyless metadata may load in the background; UI uses selectors
  and test IDs (`login-*`, `search-input`, `library-item-*`, `segment-*`) where text is dynamic.
- On iOS, first signup can show the system “Save Password?” sheet; flows dismiss it with “Not Now” when present.
- Validate flow edits with `maestro check-syntax apps/app/.maestro/onboarding/*.yaml apps/app/.maestro/flows/*.yaml`.
  `config.yaml` and `onboarding/01-first-run.yaml` are not part of the default signed-in flow glob.
