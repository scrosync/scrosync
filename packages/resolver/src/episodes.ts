import type { SvodItem } from '@stream-sync/adapters';
import { normalize, titleSimilarity } from './score';

export interface EpisodeRef {
  season: number;
  episode: number;
  name?: string | null;
}

const SAME_TITLE = 0.9;
const GENERIC = /^(episode|ep|folge|episodio|épisode)\s*(\d+)$/i;

/**
 * Finds the TMDB (season, episode) of a provider episode:
 *   explicit S/E  ->  Crunchyroll absolute number (checked against the title)  ->  episode title within the season
 *   ->  "Episode N" in a single-season show.  Null when unsure; the caller never guesses.
 */
export function matchEpisode(episodes: EpisodeRef[], item: Pick<SvodItem, 'season' | 'episode' | 'absoluteEpisode' | 'episodeTitle'>): EpisodeRef | null {
  const regular = episodes.filter((e) => e.season > 0).sort((a, b) => a.season - b.season || a.episode - b.episode);
  if (item.season != null && item.episode != null) return regular.find((e) => e.season === item.season && e.episode === item.episode) ?? { season: item.season, episode: item.episode };
  const byTitle = (pool: EpisodeRef[]) => (item.episodeTitle ? pool.filter((e) => e.name && titleSimilarity(e.name, item.episodeTitle!) >= SAME_TITLE) : []);
  if (item.absoluteEpisode != null) {
    // Providers merge or split seasons differently from TMDB; the title wins when it disagrees with the count.
    const titled = byTitle(regular);
    if (titled.length === 1) return titled[0]!;
    return regular[item.absoluteEpisode - 1] ?? null;
  }
  const inSeason = item.season != null ? regular.filter((e) => e.season === item.season) : regular;
  const titled = byTitle(inSeason);
  if (titled.length === 1) return titled[0]!;
  if (titled.length === 0 && item.season != null) {
    const anywhere = byTitle(regular);
    if (anywhere.length === 1) return anywhere[0]!;
  }
  const generic = item.episodeTitle ? GENERIC.exec(normalize(item.episodeTitle)) : null;
  if (generic) {
    const seasons = new Set(regular.map((e) => e.season));
    const season = item.season ?? (seasons.size === 1 ? [...seasons][0]! : null);
    if (season != null) return regular.find((e) => e.season === season && e.episode === Number(generic[2])) ?? null;
  }
  return null;
}
