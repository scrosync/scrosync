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
- **Logo:** play button cut into three rows (FigCraft Logo page, option E), ink on amber. Every icon file is made from it.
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
| `design/figcraft/` | private design repo | FigCraft master, app screens, landing page boards, logo options, exports. |
| `apps/web/` | main repo | Next.js + Tailwind landing page implementing the FigCraft landing design. |
| `apps/docs/` | main repo | Fumadocs documentation site. |
| `apps/app/` | main repo | Expo / React Native app (iOS, Android, web). |
| `apps/extension/` | main repo | Browser extension adapters. |
| `apps/server/` | main repo | Spring Boot server. |
| `DESIGN.md` | main repo | This file. |

## Landing page

The landing page in `apps/web` is ahead of the FigCraft boards `L1 · Desktop landing` and `L2 · Mobile landing`. The code
is the current design; redraw the boards from it before using them again. What changed:

- Screenshots of the real app replace the drawn phones. They live in `apps/web/assets/shots` and show an invented
  library: never use real titles or a real account.
- No small labels above headings, no numbered cards, no icon cards. Sections are divided by lines and by `surface`.
- Every claim is something the app does today. `SERVICES` and `SYNC` in `apps/web/app/page.tsx` must match
  `apps/docs/content/docs/svod.mdx` and `apps/docs/content/docs/integrations.mdx`.
- Prices are in `apps/web/lib/site.ts`. Addresses, the legal name and the contact address come from the environment
  (`apps/web/.env.example`); the production build stops when one is missing.

## App UI spec

The app screen contract (`SPEC.md`) and approved decisions (`DECISIONS.md`) live in the private design repository.

## Commands

```bash
# private design repo (from design/figcraft)
python3 build.py                 # rebuild scrosync-design.figcraft + exports/<page>/*.png
python3 build.py --only landing  # rebuild only the landing boards into exports/_scratch/landing/

# main repo
bun run --filter @scrosync/web dev     # landing page
bun run --filter @scrosync/web build

bun run --filter @scrosync/docs dev    # Fumadocs docs site
```
