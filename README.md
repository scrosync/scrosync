<p align="center">
  <img src="apps/web/app/icon.svg" width="72" height="72" alt="">
</p>
<h1 align="center">ScroSync</h1>
<p align="center"><strong>One watch history. Every screen.</strong></p>
<p align="center">
  <a href="apps/docs/content/docs/index.mdx">Docs</a> ·
  <a href="apps/docs/content/docs/self-hosting.mdx">Self-host</a> ·
  <a href="CONTRIBUTING.md">Contribute</a> ·
  <a href="SECURITY.md">Security</a>
</p>

<p align="center">
  <img src="apps/web/assets/shots/home.webp" width="220" alt="Home: the next episode to watch tonight and what airs this week">
  <img src="apps/web/assets/shots/show.webp" width="220" alt="A show page with the next episode and where to watch it">
  <img src="apps/web/assets/shots/stats.webp" width="220" alt="Stats: hours watched, streaks and top genres">
</p>

## Why

Netflix, Prime Video, Plex, Jellyfin, Stremio and Trakt each keep their own history, and none of them talk to each
other. ScroSync puts every play in one library and keeps the services you link in step.

## What it does

- **Reads streaming services on your device.** Netflix, Prime Video, Crunchyroll, YouTube, JioHotstar and Apple TV+,
  through the app or the browser extension. Your sign-ins and cookies never leave it.
- **Syncs both ways** with Plex, Jellyfin, Emby, Trakt, SIMKL, Stremio and AniList. The latest play wins, episode by
  episode. Kodi and mpv send their plays in.
- **One show, wherever you watched it.** Half a season on one service and the rest on Plex is still one show.
- **Imports** from Trakt, Letterboxd, IMDb and MyDramaList, and exports everything at any time.
- **Private.** Strict E2EE mode encrypts your library on your device before it syncs. No ads, no analytics.
- **No API keys needed.** Titles come from Wikidata, Wikipedia and TVmaze. A TMDB token is optional.

## Get started

**ScroSync Hosted** runs it for you: a 7-day free trial, then $1.50 a month, $10 a year or $59 once.

**Self-hosting** is free. On one machine with Docker:

```bash
./scripts/init-env.sh scrosync.example.com   # writes .env with fresh passwords and keys
docker compose up -d                         # gets an HTTPS certificate for that name
```

The first start builds the server, which needs 8 GB of memory; prebuilt images from a release skip that. Already running
a reverse proxy? See [Self-hosting](apps/docs/content/docs/self-hosting.mdx).

## Contributing

Bug reports, ideas and code are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers setup, tests and the rules the code
keeps. Your first pull request asks you to sign the [CLA](CLA.md). Everyone follows the
[Code of Conduct](CODE_OF_CONDUCT.md).

## Security

Report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md).

## License

ScroSync is free software under the [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`). If you
run a modified version as a network service, offer its source to the people who use it (section 13).

Third-party parts keep their own licences, for example the Lucide icons (ISC) and the Expo template notice in
`apps/app/LICENSE` (MIT).
