# ScroSync Design

This file is the design entry point for the main repository. The editable design
source lives in the nested design repository at [`design/figcraft/`](design/figcraft/README.md);
the marketing site implementation lives in [`apps/web`](apps/web).

## Brand

- **Name:** ScroSync (`scrosync` for slugs, packages and env vars, `SCROSYNC_` for env vars).
- **Tagline:** One watch history. Every screen.
- **Direction:** Cinema Dark — near-black canvas, poster-first, one amber accent.
- **Type:** Manrope everywhere (400–800). JetBrains Mono for code snippets.
- **Shape:** Cards 24 px radius, controls/chips pill, posters 16 px, 8 px grid.
- **Iconography:** Lucide, 2.0 px stroke (2.4 active).
- **Motion:** Quiet. Hover states and scroll reveals only; no decorative animation.

### Colour tokens

| Token | Dark | Light |
| --- | --- | --- |
| `bg` | `#0B0B0D` | `#F7F6F3` |
| `surface` | `#17171B` | `#FFFFFF` |
| `surface2` | `#232329` | `#ECEAE5` |
| `text` | `#F4F4F5` | `#141416` |
| `muted` | `#9A9AA3` | `#6A6A72` |
| `border` | `#2A2A31` | `#E2E0DA` |
| `accent` | `#F5B841` | `#F2B33D` |
| `onAccent` | `#1A1200` | `#1A1200` |
| `link` | `#F5B841` | `#A86A00` |
| `good` | `#4ADE80` | `#15803D` |
| `warn` | `#FBBF24` | `#B45309` |
| `danger` | `#F87171` | `#DC2626` |

## Where things live

| Path | Repo | What it is |
| --- | --- | --- |
| `design/figcraft/` | `scrosync-figcraft` (nested repo) | FigCraft master, app screens, landing page boards, exports. |
| `apps/web/` | main repo | Next.js + Tailwind landing page implementing the FigCraft landing design. |
| `docs/` | `scrosync-docs` (nested repo) | Fumadocs documentation site, old markdown docs and AI notes (graft map). |
| `apps/app/` | main repo | Expo / React Native app (iOS, Android, web). |
| `apps/extension/` | main repo | Browser extension adapters. |
| `apps/server/` | main repo | Spring Boot server. |
| `.opencode/AGENTS.md` | main repo | Agent rules. |
| `DESIGN.md` | main repo | This file. |

## Landing page

The approved landing page design is **Landing** page in `scrosync-design.figcraft`:

- `L1 · Desktop landing` — 1440 × 5100 board: nav, hero with phone mockup, services strip,
  how it works, app showcase, bento features, integrations, CTA, footer.
- `L2 · Mobile landing` — 390 × 3560 board.

It is implemented in `apps/web` with Next.js, Tailwind CSS v4 and Lucide icons. Links to
documentation use `NEXT_PUBLIC_DOCS_URL` (defaults to `/docs`).

## App UI spec

The app screen contract remains in `design/figcraft/SPEC.md` and approved decisions in
`design/figcraft/DECISIONS.md`.

## Commands

```bash
# design repo (from design/figcraft)
python3 build.py                 # rebuild scrosync-design.figcraft + exports/<page>/*.png
python3 build.py --only landing  # rebuild only the landing boards into exports/_scratch/landing/

# main repo
bun run --filter @scrosync/web dev     # landing page
bun run --filter @scrosync/web build

# docs repo (from docs)
bun run dev                      # Fumadocs docs site
```
