# Contributing to ScroSync

Thanks for helping. Bug reports, ideas and code are all welcome.

- **Bugs and ideas:** open an issue with one of the forms. For a sync problem, attach the debug report from
  You → Diagnostics → *Export debug report*. It holds no titles, ids, cookies or tokens.
- **Security problems:** never in a public issue. See [SECURITY.md](SECURITY.md).
- **Code:** for anything bigger than a small fix, open an issue first so we can agree on the approach.

Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Contributor License Agreement

Before your first pull request is merged, you sign the [CLA](CLA.md) by posting the comment the bot asks for. ScroSync
is AGPL-licensed, and the app stores' terms do not fit the AGPL; the CLA is what lets your code ship in the iOS and
Android apps. You keep your copyright, and every version with your code stays available under the AGPL.

## Set up

You need Bun 1.5+, Java 25 for the server, and Docker for the server tests and self-hosting.

```bash
bun install
bun run lint
bun run typecheck
bun run test                            # Vitest and Gradle tests (needs Docker)
bun run --filter @scrosync/app start    # app (Expo)
bun run --filter @scrosync/web dev      # landing page
bun run --filter @scrosync/docs dev     # docs site
bun run --filter @scrosync/server build # server jar
```

Full-stack E2E with real Postgres, OpenBao Transit, the native server, Mailpit and Jellyfin in Docker:

```bash
bun run e2e:stack            # add --no-build to reuse scrosync-server:e2e, --keep to inspect containers
```

Mobile E2E with Maestro is described in [the docs](apps/docs/content/docs/mobile-e2e.mdx).

## Layout

| Path | What it is |
| --- | --- |
| `apps/app/` | Expo / React Native app for iOS, Android and web |
| `apps/extension/` | Browser extension that reads streaming services in your own signed-in tab |
| `apps/server/` | Spring Boot and Postgres API, built as a GraalVM native image |
| `apps/web/` | Landing page (Next.js and Tailwind) |
| `apps/docs/` | Documentation site (Fumadocs) |
| `packages/` | Shared TypeScript: `core`, `adapters`, `resolver`, `stremio-codec` |
| `extras/` | Kodi service and mpv script |
| `scripts/` | HAR sanitizer, E2E runners, `init-env.sh` |
| `deploy/` | OpenBao setup for the compose files |

Design tokens are in [DESIGN.md](DESIGN.md).

## Rules the code keeps

1. The server never calls commercial streaming services. Only Jellyfin, Plex, Emby, Stremio and the opt-in trackers
   (Trakt, SIMKL, AniList) talk to it.
2. On mobile, streaming-service WebViews run in the foreground only, never inside a background task.
3. Cookies never leave the WebView or the provider's tab. Requests run in the provider's origin with the page's own
   credentials.
4. In the browser, adapters run inside a real provider tab (`world: 'MAIN'`), never from the service worker.
5. Sync revisions come from `user_sync_state ... FOR UPDATE`, never from a bare sequence.
6. Never spoof the User-Agent or strip browser headers.

## No personal data in the repository

- Test fixtures are synthetic. Never commit real titles, ids, account names, cookies, tokens or HAR files.
- To check an adapter against the real service, follow
  [Verifying an adapter](apps/docs/content/docs/svod.mdx): one manual capture with your own account, then
  `bun sanitize-har`, then replace what is left with made-up values.
- `.tmp/` and `*.har` are gitignored. Keep raw captures there and delete them when done.

## Pull requests

- Keep each pull request to one change, with tests for new behaviour.
- Run `bun run lint`, `bun run typecheck` and `bun run test` before you push. Server changes also need the Gradle tests to pass.
- Write commit messages as `type: what changed`, at most 72 characters, for example
  `fix: keep show-level library entries`. Types used here: `feat`, `fix`, `ui`, `test`, `docs`, `refactor`, `chore`.
- Give the pull request a title in the same format. Pull requests are squash merged, so the title becomes the commit
  message; a check fails until it fits.
- User-facing text is short, plain English: say what happened and what the user can do.

## Running the Hosted configuration

Billing is compiled into every server but turned on only by `docker-compose.hosted.yml` (`SCROSYNC_HOSTED=true`).
Self-hosted stacks leave it off, so every `/api/v1/billing/*` endpoint returns 404.

- **Web:** set `DODO_PAYMENTS_API_KEY`, `DODO_PAYMENTS_WEBHOOK_KEY` and the monthly, annual and lifetime product ids.
  Point Dodo's webhook at `/api/v1/billing/webhook/dodo` (Standard Webhooks signature) and send it every `payment`,
  `refund`, `dispute` and `subscription` event. Without the webhook key, checkout stays off.
- **Dodo dashboard, Settings > Subscriptions:**
  - Turn off **Allow Immediate Cancellation**. It is on by default and ends access before the paid period does. Leave
    cancellation at the next billing date on.
  - Put the monthly and the annual product in one product collection and turn on **Allow Subscription Updates**.
    Customers then switch between the two in the Dodo portal. The server refuses a second subscription.
- **Mobile:** App Store and Google Play purchases use expo-iap (OpenIAP) with IAPKit verification. Set
  `IAPKIT_SECRET_KEY`, `IAPKIT_WEBHOOK_SECRET`, the IAPKit product ids and `EXPO_PUBLIC_IAP_*`. Point IAPKit lifecycle
  notifications at `/api/v1/billing/webhook/iapkit`, and configure App Store Server Notifications V2 and Google RTDN at
  the IAPKit lifecycle URL. Without the webhook secret, store purchases are not confirmed.
- **Trial:** hosted plans get 7 days. When the trial or subscription ends, hosted data APIs return 402
  `BILLING_REQUIRED`; account deletion, export, billing, and removing tokens and media servers stay available. A web
  plan that renews keeps access for three more days, because some payments are confirmed that late.
- **Account deletion:** the server first cancels the account's Dodo subscriptions through the API. If Dodo does not
  confirm, nothing is deleted. Customers cancel App Store and Google Play plans themselves.
- **Logs:** search the server log for `paid but not applied`. It marks a payment that matched no account or product.
- **Password reset:** set the `SCROSYNC_SMTP_*` variables and `SCROSYNC_MAIL_FROM`, and name the email provider in the
  privacy policy (`NEXT_PUBLIC_EMAIL_PROVIDER` in `apps/web`).

The landing page build needs `apps/web/.env.local` (copy `apps/web/.env.example`). The build stops without the first
five values, because the trial, docs and legal pages would lead nowhere.

## Licence

By contributing you agree that your contribution is licensed under the [GNU AGPL v3](LICENSE) and under the terms of
the [CLA](CLA.md).
