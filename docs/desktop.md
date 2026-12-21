# Desktop app (Tauri 2)

The desktop client lives in `apps/app/src-tauri` and wraps the same Expo web export as the browser app
(`apps/app/dist`). It targets macOS, Windows and Linux. It is a separate shell, not a second UI.

## What differs from the browser

- **Storage:** SQLite runs in Rust (`rusqlite`) at the fixed app-data path `streamsync.db`; the webview does not
  use OPFS or SharedArrayBuffer. macOS: `~/Library/Application Support/dev.streamsync.desktop/streamsync.db`,
  Windows: `%APPDATA%\dev.streamsync.desktop\streamsync.db`, Linux:
  `~/.local/share/dev.streamsync.desktop/streamsync.db`.
- **Secrets:** the refresh token, E2EE master key and TMDB token go to the OS keychain / credential manager
  (macOS Keychain, Windows Credential Manager, Linux Secret Service). Server URL and device id stay in
  webview local storage.
- **Auth:** the desktop shell uses the native token flow (no web cookie), matching the iOS/Android clients.
  The server accepts the Tauri webview origins (`tauri://localhost` and `http://tauri.localhost`) for API
  requests by default. `STREAMSYNC_CORS_ALLOWED_ORIGINS` still adds other origins, such as the dev server.
- **Files:** import and export use native open/save dialogs; links open in the system browser.
- **Streaming services:** sync needs the StreamSync browser extension, which the desktop WebView cannot load.
  Use the web app to connect those services, or import history in the desktop app.

## Build

Prerequisites: Rust 1.92+ (stable), pnpm 12+, and the platform toolchain (Xcode command-line tools on macOS;
MSVC Build Tools + WebView2 on Windows; WebKitGTK 4.1 dev packages on Linux).

```sh
pnpm --filter @stream-sync/app desktop:dev    # Tauri dev against Expo on http://localhost:8081
pnpm --filter @stream-sync/app desktop:build  # production bundle in apps/app/src-tauri/target/release/bundle
```

For local dev, start the server with `STREAMSYNC_CORS_ALLOWED_ORIGINS=http://localhost:8081`. The login screen's
Advanced section sets the server URL; it defaults to `http://localhost:8080` or `EXPO_PUBLIC_SERVER_URL` at build
time.

Unsigned local builds work. Signing, notarization and an updater are not configured; each target must be built
and smoke-tested on its own OS before claiming support. macOS bundle minimum is 12.0.

## Security and checks

- `src-tauri/capabilities/default.json` grants only `core:default` to the main window; there are no shell,
  process or filesystem plugins. Native access goes through the narrow commands in `src-tauri/src/commands.rs`
  (fixed-path SQLite, validated secret keys, user-chosen import/export files, validated http/https/stremio links).
- `src-tauri/tauri.conf.json` sets a restrictive CSP; remote content and in-app navigation are not allowed.
- Run `pnpm --filter @stream-sync/app typecheck`, `cargo test --manifest-path apps/app/src-tauri/Cargo.toml`,
  and a `desktop:build` after changes. Rust unit tests cover SQL parameter validation and command input checks.
