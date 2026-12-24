import { MetadataSchema, type EpisodeMeta, type Metadata } from '@scrosync/core';
import { MetadataUnavailableError, patiently, sleep } from '@/lib/metadataRetry';
import { TMDB_TOKEN } from './metadataKeys';
import { secrets } from './secrets';
import type { Services } from './services';

/** Client-side metadata providers: TMDB with the user's own key, or the keyless Wikidata + TVmaze + Wikipedia fallback. */
const TMDB = 'https://api.themoviedb.org/3';
const WIKIDATA = 'https://www.wikidata.org/w/api.php';
const TVMAZE = 'https://api.tvmaze.com';
const WIKIPEDIA_REST = 'https://en.wikipedia.org/api/rest_v1/page/summary';
const TMDB_MOVIE = 'P4947';
const TMDB_TV = 'P4983';
const IMDB = 'P345';
const TVDB = 'P4835';
const TVMAZE_ID = 'P8600';
const OFFICIAL_WEBSITE = 'P856';
const PUBLISHED = 'P577';
const STARTED = 'P580';
const DURATION = 'P2047';
const MINUTE = 'http://www.wikidata.org/entity/Q7727';
const CREW_JOBS = new Set(['Director', 'Writer', 'Screenplay', 'Creator', 'Producer']);
const EPISODE_JOBS = new Set(['Director', 'Writer', 'Teleplay', 'Story', 'Screenplay']);

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const text = (node: Json, field: string): string | null => {
  if (!node || node[field] == null) return null;
  const s = String(node[field]);
  return s ? s : null;
};
const integer = (node: Json, field: string): number | null => (node && typeof node[field] === 'number' ? Math.trunc(node[field]) : null);
const firstNonNull = <T,>(a: T | null | undefined, b: T | null | undefined): T | null => (a != null ? a : b ?? null);

async function getJson(url: string, init?: RequestInit): Promise<Json | null> {
  const res = await fetch(url, init);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function tmdb(token: string, path: string, params: Record<string, string | number | null | undefined> = {}): Promise<Json | null> {
  const url = new URL(TMDB + path);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') url.searchParams.set(k, String(v));
  return getJson(url.toString(), { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } }).catch((e) => {
    throw e instanceof Error && e.message === 'HTTP 401' ? new Error('TMDB no longer accepts your token. Check it in Settings.') : e;
  });
}

// ---------------------------------------------------------------- keyless fallback (Wikidata + TVmaze + Wikipedia)

let wikiTail: Promise<unknown> = Promise.resolve();
let nextWikiSlot = 0;
let wikiBusyUntil = 0;

/** One Wikidata request at a time, at most one a second. A refusal stops every caller until the time the server named. */
function wiki(params: Record<string, string>): Promise<Json> {
  const url = new URL(WIKIDATA);
  for (const [k, v] of Object.entries({ ...params, format: 'json', origin: '*' })) url.searchParams.set(k, v);
  const run = async () => {
    const busy = wikiBusyUntil - Date.now();
    if (busy > 0) throw new MetadataUnavailableError(busy);
    const wait = nextWikiSlot - Date.now();
    if (wait > 0) await sleep(wait);
    const res = await fetch(url.toString()).catch(() => null);
    nextWikiSlot = Date.now() + 1000;
    if (!res || res.status === 429 || res.status >= 500) {
      const ms = (Number(res?.headers.get('retry-after')) || 5) * 1000;
      if (res) wikiBusyUntil = Date.now() + ms;
      throw new MetadataUnavailableError(ms);
    }
    if (!res.ok) throw new Error(`Wikidata ${res.status}`);
    return res.json();
  };
  const call = () => patiently(run, { tries: 2, maxWaitMs: 10_000 });
  const p = wikiTail.then(call, call);
  wikiTail = p.catch(() => undefined);
  return p;
}

const wikiLang = (language?: string | null) => (language ? language.split('-')[0]!.toLowerCase() : 'en');
// Wikidata stores many labels/descriptions under the language-agnostic `mul` code.
const languages = (lang: string) => (lang === 'en' ? 'en|mul' : `${lang}|en|mul`);

const claimText = (entity: Json, prop: string): string | null => {
  for (const s of entity?.claims?.[prop] ?? []) {
    const v = s?.mainsnak?.datavalue?.value;
    if (s.rank !== 'deprecated' && typeof v === 'string') return v;
  }
  return null;
};

const claimsContain = (entity: Json, prop: string, value: string): boolean => {
  for (const s of entity?.claims?.[prop] ?? []) {
    const v = s?.mainsnak?.datavalue?.value;
    if (s.rank === 'deprecated') continue;
    const id = typeof v === 'string' ? v : v?.id;
    if (id === value) return true;
  }
  return false;
};

function claimDate(entity: Json, prop: string, yearOk: boolean): string | null {
  let best: string | null = null;
  for (const s of entity?.claims?.[prop] ?? []) {
    const v = s?.mainsnak?.datavalue?.value;
    const time = text(v, 'time');
    const precision = integer(v, 'precision');
    if (!time || precision == null || !/^\+\d{4}-/.test(time)) continue;
    const d = precision >= 11 ? time.slice(1, 11) : precision >= 9 && yearOk ? time.slice(1, 5) : null;
    if (d && (best == null || d < best)) best = d;
  }
  return best;
}

function claimMinutes(entity: Json): number | null {
  for (const s of entity?.claims?.[DURATION] ?? []) {
    const v = s?.mainsnak?.datavalue?.value;
    if (text(v, 'unit') === MINUTE && text(v, 'amount') != null) return Math.round(Number(text(v, 'amount')));
  }
  return null;
}

const numberString = (s: string | null): number | null => (s && /^\d{1,9}$/.test(s) ? Number(s) : null);

function field(entity: Json, group: string, lang: string): string | null {
  return firstNonNull(text(entity?.[group]?.[lang], 'value'), firstNonNull(text(entity?.[group]?.en, 'value'), text(entity?.[group]?.mul, 'value')));
}

const CHARACTERS: Record<string, string> = { '&amp;': '&', '&quot;': '"', '&#39;': "'" };

function plain(html: string | null): string | null {
  if (!html) return null;
  // Each part after a "<" starts with the rest of a tag, up to its ">" if it has one.
  const words = html.split('<').map((part, i) => (i === 0 ? part : part.split('>').slice(1).join('>'))).join('');
  // In one pass, so that "&amp;quot;" stays the "&quot;" it stands for.
  const s = words.replace(/&(?:amp|quot|#39);/g, (c) => CHARACTERS[c]!).trim();
  return s || null;
}

function normalizeCredits(person: Json) {
  const seen = new Set<string>();
  const credits = (person.credits ?? []).filter((c: Json) => {
    const k = `${c.media_type}:${Number(c.id)}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  credits.sort((a: Json, b: Json) => {
    const da = a.date ?? null;
    const db = b.date ?? null;
    if (da == null) return db == null ? 0 : 1;
    if (db == null) return -1;
    return db < da ? 1 : db > da ? -1 : 0;
  });
  person.credits = credits.slice(0, 60);
  return person;
}

async function openSearch(query: string, type: 'multi' | 'movie' | 'tv'): Promise<Json> {
  const lang = 'en';
  const hits = (await wiki({ action: 'wbsearchentities', search: query, language: lang, uselang: lang, type: 'item', limit: '20' })).search ?? [];
  const ids = hits.map((h: Json) => String(h.id ?? '')).filter((id: string) => /^Q\d+$/.test(id));
  if (ids.length === 0) return { results: [] };
  const entities = (await wiki({ action: 'wbgetentities', ids: ids.join('|'), props: 'labels|claims', languages: languages(lang) })).entities ?? {};
  const results: Json[] = [];
  for (const id of ids) {
    const e = entities[id];
    const label = field(e, 'labels', lang);
    for (const t of type === 'multi' ? ['movie', 'tv'] : [type]) {
      const tmdbId = numberString(claimText(e, t === 'movie' ? TMDB_MOVIE : TMDB_TV));
      if (tmdbId == null || !label) continue;
      const r: Json = { id: tmdbId, [t === 'movie' ? 'title' : 'name']: label };
      const date = t === 'movie' ? claimDate(e, PUBLISHED, true) : firstNonNull(claimDate(e, STARTED, true), claimDate(e, PUBLISHED, true));
      if (date) r[t === 'movie' ? 'release_date' : 'first_air_date'] = date;
      if (type === 'multi') r.media_type = t;
      results.push(r);
    }
  }
  return { results };
}

async function openSearchPeople(query: string, language?: string | null): Promise<Json> {
  const lang = wikiLang(language);
  const hits = (await wiki({ action: 'wbsearchentities', search: query, language: lang, uselang: lang, type: 'item', limit: '20' })).search ?? [];
  const ids = hits.map((h: Json) => String(h.id ?? '')).filter((id: string) => /^Q\d+$/.test(id));
  if (ids.length === 0) return { results: [] };
  const entities = (await wiki({ action: 'wbgetentities', ids: ids.join('|'), props: 'labels|descriptions|claims', languages: languages(lang) })).entities ?? {};
  const results: Json[] = [];
  for (const id of ids) {
    const e = entities[id];
    const name = field(e, 'labels', lang);
    if (!name || !claimsContain(e, 'P31', 'Q5')) continue;
    results.push({ id, name, known_for: field(e, 'descriptions', lang), profile_path: null, known_for_titles: [] });
  }
  return { results };
}

async function collectWorks(qid: string, prop: string, role: string, works: Map<string, string>) {
  const r = await wiki({ action: 'query', list: 'search', srsearch: `haswbstatement:${prop}=${qid}`, srlimit: '50' });
  for (const h of r?.query?.search ?? []) {
    const id = String(h.title ?? '');
    if (/^Q\d+$/.test(id) && !works.has(id)) works.set(id, role);
  }
}

async function openPerson(qid: string, language?: string | null): Promise<Json | null> {
  const lang = wikiLang(language);
  const e = (await wiki({ action: 'wbgetentities', ids: qid, props: 'labels|descriptions|claims', languages: languages(lang) })).entities?.[qid];
  if (!claimsContain(e, 'P31', 'Q5')) return null;
  const works = new Map<string, string>();
  await collectWorks(qid, 'P161', 'Cast', works);
  await collectWorks(qid, 'P57', 'Director', works);
  const out: Json = { id: qid, name: firstNonNull(field(e, 'labels', lang), qid), profile_path: null, biography: field(e, 'descriptions', lang), credits: [] };
  const ids = [...works.keys()];
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const entities = (await wiki({ action: 'wbgetentities', ids: chunk.join('|'), props: 'labels|claims', languages: languages(lang) })).entities ?? {};
    for (const id of chunk) {
      const work = entities[id];
      const title = field(work, 'labels', lang);
      if (!title) continue;
      const movieId = numberString(claimText(work, TMDB_MOVIE));
      const tvId = numberString(claimText(work, TMDB_TV));
      const role = works.get(id)!;
      if (movieId != null) {
        out.credits.push({ id: movieId, media_type: 'movie', title, date: claimDate(work, PUBLISHED, true), poster_path: null, role });
      }
      if (tvId != null) {
        out.credits.push({
          id: tvId,
          media_type: 'tv',
          title,
          date: firstNonNull(claimDate(work, STARTED, true), claimDate(work, PUBLISHED, true)),
          poster_path: null,
          role,
        });
      }
    }
  }
  return normalizeCredits(out);
}

async function widgetEntity(prop: string, value: string): Promise<Json | null> {
  const hits = (await wiki({ action: 'query', list: 'search', srsearch: `haswbstatement:${prop}=${value}`, srlimit: '1' })).query?.search ?? [];
  const q = String(hits[0]?.title ?? '');
  if (!/^Q\d+$/.test(q)) return null;
  return (await wiki({ action: 'wbgetentities', ids: q, props: 'labels|claims|sitelinks|descriptions', languages: languages('en') })).entities?.[q] ?? null;
}

async function wikipediaSummary(entity: Json): Promise<{ extract: string | null; description: string | null } | null> {
  const title = text(entity?.sitelinks?.enwiki, 'title');
  if (!title) return null;
  try {
    const body = await getJson(`${WIKIPEDIA_REST}/${encodeURIComponent(title.replaceAll(' ', '_'))}`);
    if (!body) return null;
    return { extract: text(body, 'extract'), description: text(body, 'description') };
  } catch {
    return null;
  }
}

/** Null means TVmaze does not know it; a refusal or outage throws, so it is never mistaken for a show without episodes. */
const tvmaze = (path: string) =>
  getJson(TVMAZE + path).catch(() => {
    throw new MetadataUnavailableError(5000);
  });

async function tvmazeShow(imdb: string | null, tvdb: number | null, tvmazeId?: string | null): Promise<Json | null> {
  const byId = (id: number | string) => tvmaze(`/shows/${id}?embed[]=episodes&embed[]=nextepisode`);
  if (tvmazeId && /^\d+$/.test(tvmazeId)) {
    const show = await byId(tvmazeId);
    if (show) return show;
  }
  const lookups: [string, string][] = [];
  if (imdb) lookups.push(['imdb', imdb]);
  if (tvdb != null) lookups.push(['thetvdb', String(tvdb)]);
  for (const [k, v] of lookups) {
    const show = await tvmaze(`/lookup/shows?${k}=${encodeURIComponent(v)}`);
    const id = integer(show, 'id');
    if (id != null) return byId(id);
  }
  return null;
}

function tvEpisode(ep: Json): EpisodeMeta {
  return {
    season: integer(ep, 'season') ?? 0,
    episode: integer(ep, 'number') ?? 0,
    airDate: text(ep, 'airdate'),
    name: text(ep, 'name'),
    runtime: integer(ep, 'runtime'),
    stillPath: text(ep.image, 'medium'),
    overview: plain(text(ep, 'summary')),
  };
}

async function openMetadata(tmdbId: number, mediaType: 'movie' | 'tv'): Promise<Metadata | null> {
  const tv = mediaType === 'tv';
  const e = await widgetEntity(tv ? TMDB_TV : TMDB_MOVIE, String(tmdbId));
  if (!e) return null;
  const imdbId = claimText(e, IMDB);
  const title = field(e, 'labels', 'en');
  const refreshedAt = new Date().toISOString();
  if (!tv) {
    return MetadataSchema.parse({
      tmdbId,
      mediaType,
      imdbId,
      tvdbId: null,
      title,
      posterPath: null,
      runtimeMins: claimMinutes(e),
      releaseDate: claimDate(e, PUBLISHED, false),
      genres: [],
      episodes: [],
      nextEpisode: null,
      refreshedAt,
    });
  }
  const tvdbId = numberString(claimText(e, TVDB));
  const premiered = firstNonNull(claimDate(e, STARTED, false), claimDate(e, PUBLISHED, false));
  const show = await tvmazeShow(imdbId, tvdbId, claimText(e, TVMAZE_ID));
  if (!show) {
    return MetadataSchema.parse({
      tmdbId,
      mediaType,
      imdbId,
      tvdbId,
      title,
      posterPath: null,
      runtimeMins: null,
      releaseDate: premiered,
      genres: [],
      episodes: [],
      nextEpisode: null,
      refreshedAt,
    });
  }
  const episodes: EpisodeMeta[] = [];
  for (const ep of show._embedded?.episodes ?? []) {
    if (integer(ep, 'season') != null && integer(ep, 'number') != null) episodes.push(tvEpisode(ep));
  }
  const next = show._embedded?.nextepisode;
  return MetadataSchema.parse({
    tmdbId,
    mediaType,
    imdbId,
    tvdbId,
    title: firstNonNull(title, text(show, 'name')),
    posterPath: text(show.image, 'medium'),
    runtimeMins: firstNonNull(integer(show, 'runtime'), integer(show, 'averageRuntime')),
    releaseDate: firstNonNull(text(show, 'premiered'), premiered),
    genres: (show.genres ?? []).map(String).filter(Boolean),
    episodes,
    nextEpisode: integer(next, 'season') != null && integer(next, 'number') != null ? tvEpisode(next) : null,
    refreshedAt,
  });
}

async function openFindTitle(externalId: string, source: string, mediaType: 'movie' | 'tv'): Promise<number | null> {
  const prop = source === 'imdb_id' ? IMDB : source === 'tvdb_id' ? TVDB : null;
  if (!prop) return null;
  const e = await widgetEntity(prop, externalId);
  return e ? numberString(claimText(e, mediaType === 'tv' ? TMDB_TV : TMDB_MOVIE)) : null;
}

// ---------------------------------------------------------------- TMDB

function tmdbGenres(node: Json): string[] {
  return (node?.genres ?? []).map((g: Json) => String(g.name ?? '')).filter(Boolean);
}

async function tmdbMetadata(token: string, id: number, mediaType: 'movie' | 'tv'): Promise<Metadata | null> {
  const refreshedAt = new Date().toISOString();
  if (mediaType === 'movie') {
    const m = await tmdb(token, `/movie/${id}`, { append_to_response: 'external_ids' });
    if (!m) return null;
    return MetadataSchema.parse({
      tmdbId: id,
      mediaType,
      imdbId: text(m.external_ids, 'imdb_id'),
      tvdbId: integer(m.external_ids, 'tvdb_id'),
      title: text(m, 'title'),
      posterPath: text(m, 'poster_path'),
      runtimeMins: integer(m, 'runtime'),
      releaseDate: text(m, 'release_date'),
      genres: tmdbGenres(m),
      episodes: [],
      nextEpisode: null,
      refreshedAt,
    });
  }
  const show = await tmdb(token, `/tv/${id}`, { append_to_response: 'external_ids' });
  if (!show) return null;
  const original = text(show, 'original_language');
  const seasons: number[] = (show.seasons ?? []).map((s: Json) => integer(s, 'season_number')).filter((n: number | null): n is number => n != null);
  const episodes: EpisodeMeta[] = [];
  const placeholder = (name: string | null, ep: Json) => name == null || name === `Episode ${Number(ep.episode_number ?? 0)}`;
  for (let i = 0; i < seasons.length; i += 20) {
    const chunk = seasons.slice(i, i + 20);
    const appended = chunk.map((n) => `season/${n}`).join(',');
    const r = await tmdb(token, `/tv/${id}`, { append_to_response: appended });
    let local: Json | null = null;
    for (const n of chunk) {
      const list = r?.[`season/${n}`]?.episodes ?? [];
      for (let k = 0; k < list.length; k++) {
        const e = list[k];
        let name = text(e, 'name');
        let overview = text(e, 'overview');
        if ((placeholder(name, e) || overview == null) && original && original !== 'en') {
          if (!local) local = await tmdb(token, `/tv/${id}`, { append_to_response: appended, language: original });
          const own = local?.[`season/${n}`]?.episodes?.[k];
          if (own && integer(own, 'episode_number') === Number(e.episode_number)) {
            if (placeholder(name, e) && !placeholder(text(own, 'name'), own)) name = text(own, 'name');
            if (overview == null) overview = text(own, 'overview');
          }
        }
        episodes.push({
          season: Number(e.season_number ?? 0),
          episode: Number(e.episode_number ?? 0),
          airDate: text(e, 'air_date'),
          name,
          runtime: integer(e, 'runtime'),
          stillPath: text(e, 'still_path'),
          overview,
        });
      }
    }
  }
  const next = show.next_episode_to_air;
  const nextEpisode: EpisodeMeta | null =
    next && typeof next === 'object'
      ? (episodes.find((e) => e.season === Number(next.season_number) && e.episode === Number(next.episode_number)) ?? {
          season: Number(next.season_number ?? 0),
          episode: Number(next.episode_number ?? 0),
          airDate: text(next, 'air_date'),
          name: text(next, 'name'),
          runtime: integer(next, 'runtime'),
          stillPath: text(next, 'still_path'),
          overview: text(next, 'overview'),
        })
      : null;
  const runTimes = show.episode_run_time;
  return MetadataSchema.parse({
    tmdbId: id,
    mediaType,
    imdbId: text(show.external_ids, 'imdb_id'),
    tvdbId: integer(show.external_ids, 'tvdb_id'),
    title: text(show, 'name'),
    posterPath: text(show, 'poster_path'),
    runtimeMins: Array.isArray(runTimes) && runTimes.length ? Number(runTimes[0]) : null,
    releaseDate: text(show, 'first_air_date'),
    genres: tmdbGenres(show),
    episodes,
    nextEpisode,
    refreshedAt,
  });
}

function certification(m: Json, tv: boolean): string | null {
  for (const region of ['IN', 'US']) {
    for (const r of m?.[tv ? 'content_ratings' : 'release_dates']?.results ?? []) {
      if (text(r, 'iso_3166_1') !== region) continue;
      if (tv) return text(r, 'rating');
      for (const d of r.release_dates ?? []) if (text(d, 'certification')) return text(d, 'certification');
    }
  }
  return null;
}

function trailer(m: Json): string | null {
  let any: string | null = null;
  for (const v of m?.videos?.results ?? []) {
    if (text(v, 'site') !== 'YouTube' || text(v, 'type') !== 'Trailer') continue;
    if (v.official === true) return text(v, 'key');
    if (!any) any = text(v, 'key');
  }
  return any;
}

const creditPerson = (c: Json, role: string | null) => ({
  id: Number(c.id ?? 0),
  name: text(c, 'name'),
  role,
  profile_path: text(c, 'profile_path'),
});

async function openTitleDetails(tmdbId: number, mediaType: 'movie' | 'tv'): Promise<Json | null> {
  const tv = mediaType === 'tv';
  const entity = await widgetEntity(tv ? TMDB_TV : TMDB_MOVIE, String(tmdbId));
  if (!entity) return null;
  const wiki = await wikipediaSummary(entity).catch(() => null);
  const out: Json = {
    overview: wiki?.extract ?? null,
    homepage: claimText(entity, OFFICIAL_WEBSITE),
    companies: [],
    crew: [],
    cast: [],
  };
  if (!tv) return out;
  const show = await tvmazeShow(claimText(entity, IMDB), numberString(claimText(entity, TVDB)), claimText(entity, TVMAZE_ID)).catch(() => null);
  if (!show) return out;
  const episodes: Json[] = show._embedded?.episodes ?? [];
  const seasons = new Set<number>();
  let lastAir: string | null = text(show, 'ended') ?? text(show, 'premiered');
  for (const ep of episodes) {
    const sn = integer(ep, 'season');
    const date = text(ep, 'airdate');
    if (sn != null && sn > 0) seasons.add(sn);
    if (date && (!lastAir || date > lastAir)) lastAir = date;
  }
  out.overview = out.overview ?? plain(text(show, 'summary'));
  out.status = text(show, 'status');
  out.homepage = out.homepage ?? text(show, 'officialSite');
  out.seasons = seasons.size || null;
  out.episodes = episodes.length || null;
  out.last_air_date = lastAir;
  const rating = show.rating?.average;
  if (typeof rating === 'number' && Number.isFinite(rating)) out.rating = Math.round(rating * 10) / 10;
  const companies = [text(show.network, 'name'), text(show.webChannel, 'name')].filter((x): x is string => !!x);
  out.companies = [...new Set(companies)];
  return out;
}

async function openEpisodeDetails(tmdbId: number, season: number, episode: number): Promise<Json | null> {
  const entity = await widgetEntity(TMDB_TV, String(tmdbId));
  if (!entity) return null;
  const show = await tvmazeShow(claimText(entity, IMDB), numberString(claimText(entity, TVDB)), claimText(entity, TVMAZE_ID)).catch(() => null);
  const ep = (show?._embedded?.episodes ?? []).find((e: Json) => integer(e, 'season') === season && integer(e, 'number') === episode);
  if (!ep) return null;
  const out: Json = {
    overview: plain(text(ep, 'summary')),
    still_path: text(ep.image, 'medium'),
    air_date: text(ep, 'airdate'),
    runtime: integer(ep, 'runtime'),
    crew: [],
    guest_stars: [],
  };
  const rating = ep.rating?.average;
  if (typeof rating === 'number' && Number.isFinite(rating)) out.rating = Math.round(rating * 10) / 10;
  return out;
}

export async function fetchTitleDetails(tmdbId: number, mediaType: 'movie' | 'tv'): Promise<Json | null> {
  const token = await secrets.get(TMDB_TOKEN);
  if (!token) return openTitleDetails(tmdbId, mediaType).catch(() => null);
  const tv = mediaType === 'tv';
  try {
    const m = await tmdb(token, `/${mediaType}/${tmdbId}`, {
      append_to_response: tv ? 'aggregate_credits,videos,content_ratings' : 'credits,videos,release_dates',
    });
    if (!m) return null;
    const out: Json = {
      overview: text(m, 'overview'),
      tagline: text(m, 'tagline'),
      backdrop_path: text(m, 'backdrop_path'),
      homepage: text(m, 'homepage'),
      status: text(m, 'status'),
      original_title: tv ? text(m, 'original_name') : text(m, 'original_title'),
      original_language: text(m, 'original_language'),
      certification: certification(m, tv),
      trailer: trailer(m),
      companies: [],
      crew: [],
      cast: [],
    };
    if (Number(m.vote_count ?? 0) > 0) {
      out.rating = Math.round(Number(m.vote_average ?? 0) * 10) / 10;
      out.vote_count = Number(m.vote_count);
    }
    if (tv) {
      out.seasons = integer(m, 'number_of_seasons');
      out.episodes = integer(m, 'number_of_episodes');
      out.last_air_date = text(m, 'last_air_date');
    } else {
      out.budget = Number(m.budget ?? 0) > 0 ? Number(m.budget) : null;
      out.revenue = Number(m.revenue ?? 0) > 0 ? Number(m.revenue) : null;
    }
    for (const c of m[tv ? 'networks' : 'production_companies'] ?? []) if (out.companies.length < 3) out.companies.push(text(c, 'name'));
    if (tv) {
      for (const c of m.created_by ?? []) if (out.crew.length < 6) out.crew.push(creditPerson(c, 'Creator'));
    } else {
      for (const c of m.credits?.crew ?? []) {
        const job = text(c, 'job');
        if (job && ['Director', 'Screenplay', 'Writer'].includes(job) && out.crew.length < 6) out.crew.push(creditPerson(c, job));
      }
    }
    for (const c of (tv ? m.aggregate_credits : m.credits)?.cast ?? []) {
      if (out.cast.length >= 20) break;
      const role = tv ? c.roles?.[0] : c;
      out.cast.push({ ...creditPerson(c, text(role, 'character')), episodes: integer(c, 'total_episode_count') });
    }
    return out;
  } catch {
    return openTitleDetails(tmdbId, mediaType).catch(() => null);
  }
}

export async function fetchEpisodeDetails(tmdbId: number, season: number, episode: number): Promise<Json | null> {
  const token = await secrets.get(TMDB_TOKEN);
  if (!token) return openEpisodeDetails(tmdbId, season, episode).catch(() => null);
  try {
    const e = await tmdb(token, `/tv/${tmdbId}/season/${season}/episode/${episode}`);
    if (!e) return null;
    const out: Json = {
      overview: text(e, 'overview'),
      still_path: text(e, 'still_path'),
      air_date: text(e, 'air_date'),
      runtime: integer(e, 'runtime'),
      crew: [],
      guest_stars: [],
    };
    if (Number(e.vote_count ?? 0) > 0) {
      out.rating = Math.round(Number(e.vote_average ?? 0) * 10) / 10;
      out.vote_count = Number(e.vote_count);
    }
    for (const c of e.crew ?? []) {
      const job = text(c, 'job');
      if (job && EPISODE_JOBS.has(job) && out.crew.length < 6) out.crew.push(creditPerson(c, job));
    }
    for (const c of e.guest_stars ?? []) {
      if (out.guest_stars.length >= 20) break;
      out.guest_stars.push(creditPerson(c, text(c, 'character')));
    }
    return out;
  } catch {
    return openEpisodeDetails(tmdbId, season, episode).catch(() => null);
  }
}

export async function searchTitles(query: string, type: 'multi' | 'movie' | 'tv'): Promise<Json> {
  const token = await secrets.get(TMDB_TOKEN);
  if (token) return (await tmdb(token, `/search/${type}`, { query })) ?? { results: [] };
  return openSearch(query, type);
}

export async function searchTitleResults(
  query: string,
  type: 'movie' | 'tv',
  language?: string,
  year?: number | null,
): Promise<Json> {
  const token = await secrets.get(TMDB_TOKEN);
  if (token) {
    const params: Record<string, string | number> = { query };
    if (language) params.language = language;
    if (year != null) params[type === 'movie' ? 'year' : 'first_air_date_year'] = year;
    return (await tmdb(token, `/search/${type}`, params)) ?? { results: [] };
  }
  return openSearch(query, type);
}

export async function searchPeople(query: string, language?: string | null): Promise<Json> {
  const token = await secrets.get(TMDB_TOKEN);
  if (!token) return openSearchPeople(query, language);
  const raw = (await tmdb(token, '/search/person', { query }))?.results ?? [];
  return {
    results: raw.map((p: Json) => ({
      id: String(p.id),
      name: text(p, 'name'),
      profile_path: text(p, 'profile_path'),
      known_for: text(p, 'known_for_department'),
      known_for_titles: (p.known_for ?? []).map((k: Json) => firstNonNull(text(k, 'title'), text(k, 'name'))).filter(Boolean).slice(0, 3),
    })),
  };
}

export async function personDetail(id: string, language?: string | null): Promise<Json | null> {
  if (id.startsWith('Q')) return openPerson(id, language);
  const token = await secrets.get(TMDB_TOKEN);
  if (!token) return null;
  const p = await tmdb(token, `/person/${id}`, { append_to_response: 'combined_credits' });
  if (!p) return null;
  const out: Json = { id, name: text(p, 'name'), profile_path: text(p, 'profile_path'), biography: text(p, 'biography'), credits: [] };
  const credit = (c: Json, role: string | null) => ({
    id: Number(c.id ?? 0),
    media_type: text(c, 'media_type'),
    title: firstNonNull(text(c, 'title'), text(c, 'name')),
    date: firstNonNull(text(c, 'release_date'), text(c, 'first_air_date')),
    poster_path: text(c, 'poster_path'),
    role,
  });
  const movieOrTv = (c: Json) => ['movie', 'tv'].includes(text(c, 'media_type') ?? '');
  for (const c of p.combined_credits?.cast ?? []) if (movieOrTv(c)) out.credits.push(credit(c, text(c, 'character')));
  for (const c of p.combined_credits?.crew ?? []) {
    const job = text(c, 'job');
    if (job && CREW_JOBS.has(job) && movieOrTv(c)) out.credits.push(credit(c, job));
  }
  return normalizeCredits(out);
}

export async function trending(): Promise<Json> {
  const token = await secrets.get(TMDB_TOKEN);
  if (!token) return { results: [] };
  try {
    const r = await tmdb(token, '/trending/all/week');
    return { results: (r?.results ?? []).filter((x: Json) => x.media_type === 'movie' || x.media_type === 'tv') };
  } catch {
    return { results: [] };
  }
}

export async function findTitle(externalId: string, source: string, mediaType: 'movie' | 'tv'): Promise<number | null> {
  const token = await secrets.get(TMDB_TOKEN);
  if (token) {
    try {
      const hits = (await tmdb(token, `/find/${encodeURIComponent(externalId)}`, { external_source: source }))?.[mediaType === 'tv' ? 'tv_results' : 'movie_results'];
      return hits?.[0] ? Number(hits[0].id) : null;
    } catch {
      return null;
    }
  }
  return openFindTitle(externalId, source, mediaType).catch(() => null);
}

/** Null means the title is unknown. A database that did not answer throws MetadataUnavailableError instead, so a sync can retry. */
async function fetchTitleMetadata(tmdbId: number, mediaType: 'movie' | 'tv', haveCopy: boolean): Promise<Metadata | null> {
  const token = await secrets.get(TMDB_TOKEN);
  if (token) {
    const meta = await tmdbMetadata(token, tmdbId, mediaType).catch(() => null);
    // The free databases know less: they fill a gap, but never replace a copy when TMDB fails.
    if (meta || haveCopy) return meta;
  }
  return openMetadata(tmdbId, mediaType).catch((e) => {
    if (e instanceof MetadataUnavailableError) throw e;
    return null;
  });
}

/** Fetches title metadata on-device, caches it locally, and in Hybrid mode gives this account's own server views a copy. Returns the cached copy when nothing better was found. */
export async function refreshMetadata(s: Services, key: string, type: 'movie' | 'tv', tmdbId: number): Promise<Metadata | null> {
  const copy = await s.store.getDoc<Metadata>('media_metadata_cache', key);
  const meta = await fetchTitleMetadata(tmdbId, type, copy != null);
  if (!meta) return copy ?? null;
  await s.store.putDoc('media_metadata_cache', key, meta);
  // The server keeps this copy for this user only: Stremio catalogs, stats and media-server matching read it.
  if ((await s.store.getMeta('privacyMode')) !== 'E2EE') {
    void s.api.request('POST', '/api/v1/metadata/cache', meta).catch(() => undefined);
  }
  return meta;
}
