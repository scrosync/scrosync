# ScroSync

One watch history. Every screen. ScroSync keeps your watch progress, watchlist
and ratings in sync across streaming services, media servers, players and
trackers. Run it yourself for free, or use ScroSync Hosted.

## Repository layout

| Path | What it is |
| --- | --- |
| `apps/app/` | Expo / React Native app (iOS, Android, web) |
| `apps/extension/` | Browser extension adapters (Chrome, Firefox, Safari) |
| `apps/server/` | Spring Boot + Postgres API server (GraalVM native + distroless image) |
| `apps/web/` | Next.js + Tailwind landing page |
| `packages/` | Shared TypeScript packages (core, adapters, resolver, stremio-codec) |
| `extras/` | Kodi service and mpv script |
| `scripts/` | HAR sanitizer, mobile E2E runner |
| `.opencode/AGENTS.md` | Agent rules (kept in this repo) |
| `DESIGN.md` | Design entry point and tokens (kept in this repo) |
| `docs/` | Separate nested Git repo: Fumadocs docs site + AI notes/graft map |
| `design/figcraft/` | Separate nested Git repo: FigCraft design file, app boards, landing page boards |

`docs/` and `design/figcraft/` are independent Git repositories placed inside this
repository as subfolders; this repo's `.gitignore` excludes them.

## Quick start

Requires Bun 1.5+ (package manager and scripts), Java 25 for the server, and Docker
for Postgres / self-hosting.

```bash
bun install
bun run typecheck
bun run --filter @scrosync/web dev      # landing page
bun run --filter @scrosync/app start    # app (Expo)
bun run --filter @scrosync/server build # server jar
bun run test                            # Vitest, type checks and Gradle tests (needs Docker)
```

Docs (from the nested repo):

```bash
cd docs
bun install
bun run dev
```

Design (from the nested repo):

```bash
cd design/figcraft
python3 build.py
```

Self-hosting:

```bash
cp .env.example .env   # fill in POSTGRES_PASSWORD, SCROSYNC_EMAIL_PEPPER (OpenBao is default KMS)
bun run --filter @scrosync/app build
docker compose up -d --build            # bundled Caddy (HTTPS + static web)

# Hosted / direct port (no Caddy) or self-host behind an existing reverse proxy:
docker compose -f docker-compose.hosted.yml up -d --build
```

Full-stack E2E (real Postgres, OpenBao Transit, native server and Jellyfin containers):

```bash
bun run e2e:stack            # add --no-build to reuse scrosync-server:e2e, --keep to inspect containers
# remote Docker daemon: E2E_HOST=<docker-host-ip> bun run e2e:stack --no-build
```

Hosted billing is enabled only by `docker-compose.hosted.yml` (`SCROSYNC_HOSTED=true`). Self-hosted stacks leave it off, so every `/api/v1/billing/*` endpoint returns 404.

- **Web:** set `DODO_PAYMENTS_API_KEY`, `DODO_PAYMENTS_WEBHOOK_KEY` and the monthly/annual/lifetime product IDs. Point Dodo's webhook at `/api/v1/billing/webhook/dodo` (Standard Webhooks signature).
- **Mobile:** App Store and Google Play purchases use expo-iap (OpenIAP) with IAPKit verification. Set `IAPKIT_SECRET_KEY`, `IAPKIT_WEBHOOK_SECRET`, the IAPKit product IDs and `EXPO_PUBLIC_IAP_*`. Point IAPKit lifecycle notifications at `/api/v1/billing/webhook/iapkit`, and configure App Store Server Notifications V2 / Google RTDN at the IAPKit lifecycle URL.
- **Trial:** hosted plans get 7 days. When the trial or subscription expires, hosted data APIs return 402 `BILLING_REQUIRED`; account deletion, export and billing stay available.

See `docs/content/docs/self-hosting.mdx` for direct-port platforms and reverse-proxy recipes
(Nginx, Apache, Caddy, Traefik, HAProxy, NPM, NAS UIs, Cloudflare Tunnel, Tailscale Funnel, IIS).

See `DESIGN.md` for design tokens, `docs/` for integration and adapter docs, and
`docs/content/docs/tooling.mdx` for the Bun migration matrix.
