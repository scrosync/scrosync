# Integrations

All integration URLs carry a **scoped integration token** (Settings → Integrations, or `POST /api/v1/tokens`).
A token works for exactly one scope (`STREMIO_ADDON`, `WEBHOOK_JELLYFIN`, `WEBHOOK_PLEX`, `WEBHOOK_EMBY`,
`SCROBBLE_API`) and can be revoked without touching your password. In **Strict E2EE** mode the server cannot read
your library, so the Stremio addon, webhooks, scrobble API and server connectors are disabled.

Plays follow the same rules everywhere: a stop at ≥ 80 % counts as watched, reports of the same title within
5 minutes are one play, and progress pings that moved < 5 % are dropped.

## Stremio addon

Install `https://<server>/stremio/<STREMIO_ADDON token>/manifest.json` (or open
`stremio://<server>/stremio/<token>/manifest.json`). Catalogs: Continue Watching, Up Next, Watchlist (movies and
series), and every list with *Show in Stremio* enabled. Items use IMDb ids so Cinemeta fills in details; titles
without one use `streamsync:tmdb:<id>` served by the addon's own meta resource.

Hooks: `GET /stremio/<token>/player/<type>/<id>/action=start|pause|stop&currentTime=<ms>&duration=<ms>.json` scrobbles
through the same engine as every other player, and `/library/<type>/<id>/action=libraryAdd|libraryRemove.json`
mirrors Stremio library changes into the watchlist.

## Stremio library sync

Settings → Integrations → Stremio shows a code; confirm it at link.stremio.com while signed in to Stremio. Imports
only fill gaps (precision `unknown`): they never add a play to, or move the time of, a title already watched
elsewhere. Resume points (`timeOffset`/`duration`) import as in-progress. Two-way sync only flags titles already in your
Stremio library. Series progress uses Stremio's
watched bitfield; a series whose anchor episode no longer exists in Cinemeta is skipped rather than guessed.

## Jellyfin

Webhook plugin → *Generic Destination*:

- URL: `https://<server>/api/v1/integrations/webhook/jellyfin/<WEBHOOK_JELLYFIN token>?user=<Jellyfin user name>`
- Notification types: Playback Start, Playback Progress, Playback Stop, User Data Saved
- Item types: Movies, Episodes; check *Send All Properties*.

`?user=` keeps other household members out. Server connector (Settings → Integrations → Jellyfin): base URL,
an API key, your Jellyfin user id, and a direction (`INBOUND`, `OUTBOUND`, `TWO_WAY`). Outbound sync marks
played (and clears the resume point) or unplayed; Jellyfin's webhook echo of those changes is ignored for 2 minutes.

## Emby

Webhooks → add `https://<server>/api/v1/integrations/webhook/emby/<WEBHOOK_EMBY token>?user=<Emby user name>`
with Playback and *Mark played/unplayed* events.

## Plex

Plex Pass webhooks: `https://<server>/api/v1/integrations/webhook/plex/<WEBHOOK_PLEX token>?user=<Plex account title>`.
`media.rate` updates your rating.

Without Plex Pass, Tautulli → Notification Agents → Webhook, same URL, JSON data for Playback Start / Pause /
Resume / Stop / Watched (use the matching `event` value):

```json
{"source":"tautulli","event":"watched","media_type":"{media_type}","title":"{show_name}",
 "tmdb_id":"{themoviedb_id}","imdb_id":"{imdb_id}","tvdb_id":"{thetvdb_id}",
 "season":"{season_num}","episode":"{episode_num}","progress":"{progress_percent}","user":"{username}"}
```

The server connector signs in with a Plex PIN (Settings → Integrations → Plex) and needs your server's URL.

## mpv and Kodi

- mpv: `extras/mpv/streamsync.lua` (instructions at the top of the file).
- Kodi: zip `extras/kodi/service.streamsync` and install from zip; set the server URL and a `SCROBBLE_API` token.

Any other player can call `POST /api/v1/scrobble/{start|pause|stop}` with `Authorization: Bearer <token>` and
`{"type":"episode","tmdbId":1399,"season":1,"episode":2,"progress":42.5,"source":"myplayer"}` (episodes use the
**show's** ids). `canonicalKey` or `title` work too.

## Trakt, SIMKL, AniList (push only)

More → Integrations → Trackers. Trakt and SIMKL use a device code (enter it on their site, then *I've approved
it*); AniList opens its authorize page and you paste the token it shows. The server stores the token encrypted and
pushes completed plays on *Sync now*: Trakt and SIMKL via `/sync/history` by TMDB id; AniList sets episode progress,
but only when its title search returns an exact title match. Nothing is read back. Not available in Strict E2EE mode,
because the server cannot see your history there. Each needs its client id in the server environment.

## Import and export

More → Import and export, on the device:

- Trakt export JSON (`watched-*.json`, `history-*.json`, `watchlist-*.json`, `ratings-*.json`)
- Letterboxd export CSV (`diary.csv`, `watched.csv`, `ratings.csv`, `watchlist.csv`)
- IMDb CSV (ratings or a list); needs a TMDB token or the server's TMDB proxy to map `tt` ids
- StreamSync JSON (round trip of the local library)

Titles are matched with the same resolver as streaming services; weak matches go to the Match Review inbox.
`GET /api/v1/export/json` returns the server copy (Hybrid mode only).

## Self-hosting with Docker

`docker-compose.yml` runs Postgres 18, the server and Caddy (HTTPS, static web app, `/api` and `/stremio` proxied):

```sh
pnpm install && pnpm --filter @stream-sync/app build   # writes apps/app/dist
cp .env.example .env                                    # set STREAMSYNC_DOMAIN, POSTGRES_PASSWORD, STREAMSYNC_MASTER_KEY
docker compose up -d --build
```

Caddy gets a public certificate for `STREAMSYNC_DOMAIN`; `localhost` uses its internal CA. The web app is served with
`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: credentialless`, which the web SQLite
store needs. Back up the `db` volume and keep `STREAMSYNC_MASTER_KEY`: without it stored connector credentials cannot
be decrypted.

## Server configuration

| Variable | Purpose |
| --- | --- |
| `STREAMSYNC_MASTER_KEY` | base64 of 32 random bytes (`openssl rand -base64 32`); encrypts connector credentials. Required for connectors. |
| `STREAMSYNC_TMDB_TOKEN` | TMDB read-access token; metadata, Up Next, id mapping. Optional: without it the server falls back to Wikidata + TVmaze (below). |
| `STREAMSYNC_OPEN_METADATA_ENABLED` | Default `true`. Keyless fallback when no TMDB token is set: Wikidata (CC0) for title search and TMDB/IMDb/TVDB ids, TVmaze (CC BY-SA) for show episodes, air dates and posters. Ids stay TMDB ids. Gaps: no movie posters or genres, no Plex/Emby episode-id lookup, weaker coverage of regional titles. Set `false` to keep titles from leaving the server when no TMDB token is set. |
| `STREAMSYNC_OMDB_KEY` | Optional OMDb key. Title pages then show IMDb (with votes), Rotten Tomatoes and Metacritic scores and awards, and a movie's box office when TMDB has none. Looked up by IMDb id, only when a title page opens, and kept for 24 hours per server process. Needs `STREAMSYNC_TMDB_TOKEN`. Free keys allow 1000 requests a day; OMDb data is CC BY-NC 4.0 and its terms are personal use only. |
| `STREAMSYNC_METADATA_CONTACT` | A URL or email of yours, put in the User-Agent the keyless fallback sends to Wikidata. Wikimedia allows clients with contact details 200 requests a minute and anonymous ones 10, so without it a first sync of a long history matches slowly and may stop with `METADATA_BUSY` until the next window. Calls are made one at a time and paced to that budget. |
| `STREAMSYNC_TRAKT_CLIENT_ID`, `STREAMSYNC_TRAKT_CLIENT_SECRET` | Trakt app for the push bridge. |
| `STREAMSYNC_SIMKL_CLIENT_ID` | SIMKL app for the push bridge. |
| `STREAMSYNC_ANILIST_CLIENT_ID` | AniList app (implicit grant) for the push bridge. |
