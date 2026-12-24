# Publishing ScroSync Companion

```bash
bun run --filter @scrosync/adapters build
SCROSYNC_ORIGINS=https://app.example.com bun run --filter @scrosync/extension package
```

This writes `release/scrosync-companion-<version>-chrome.zip` and `…-firefox.zip`. A store build talks only to the
origins in `SCROSYNC_ORIGINS`, never to localhost. Raise `version` in `package.json` before every upload.

After the first Chrome upload, build the web app with:

- `EXPO_PUBLIC_EXTENSION_ID`: the id the Chrome Web Store gives the draft. Without it Chrome cannot reach the extension.
- `EXPO_PUBLIC_EXTENSION_URL`: the store page. The app's "Get the extension" button opens it.

A store build works only with the origins it was built for, so a self-hosted server needs its own build
(see "Using it" in `docs/content/docs/svod.mdx`).

## Listing text

**Name:** ScroSync Companion

**Summary:** Lets your ScroSync library read your watch history from streaming services you are signed in to. Read-only.

**Description:**

> ScroSync keeps one watch history across your streaming services, media servers and trackers. Streaming services show
> your history only to your own browser, so this extension reads it there and passes it to the ScroSync page you have open.
>
> Works with Netflix, Prime Video, JioHotstar, Apple TV+, Crunchyroll and YouTube.
>
> - You allow each service yourself. The extension has access to none when you install it.
> - It only reads your history and Continue Watching pages. It cannot open login, account, payment or video requests.
> - It never sees your password.
> - It runs only when ScroSync asks, at most every 6 to 12 hours for each service.
>
> You need a ScroSync account. ScroSync is not affiliated with these services.

**Category:** Entertainment

## Single purpose

Read the user's own watch history from streaming services they choose, and give it to the ScroSync web app.

## Permission justifications

| Permission | Why |
| --- | --- |
| `scripting` | Runs the bundled history reader inside the streaming service's own tab, where the user's session is. |
| `storage` | Keeps the id of a running sync in session storage, so a restarted service worker can close the tab it opened. |
| Optional host permissions | One set per service. The user allows each one on the options page; none is asked for at install. |
| `externally_connectable` (Chrome), content script on the app origin (Firefox) | Lets the ScroSync page, and no other site, ask for a sync. |

**Remote code:** none. All code is in the package; the adapters are built from `packages/adapters`.

## Data disclosures

- Collected: **web history** and **website content**, limited to titles, episode numbers, watch times and progress on the
  allowed services.
- Used only for the single purpose above. Not sold, not used for advertising or credit checks.
- Passed only to the ScroSync page the user has open. In Hybrid mode that page syncs it to the user's ScroSync server; in
  Strict E2EE it is encrypted first.
- Both stores ask for a privacy policy address: use the published `/privacy` page.

## Reviewer notes

Give the reviewer a test account on the app and one streaming service they can sign in to. Steps: sign in to the
service in a tab, open the app, You > Streaming services > Connect, allow access on the options page, Sync now.
Firefox also asks for source code because the scripts are bundled: upload the repository and the two commands above.
