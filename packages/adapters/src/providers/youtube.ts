import { PROVIDERS, pageValue } from '../config';
import { shape } from '../drift';
import { SchemaDriftError } from '../errors';
import type { HistoryPage, Tier1Adapter } from '../runner';
import type { SvodItem } from '../types';

/** Shorts are 60 s or less; anything watched below 15 % was a preview or a mis-click. */
export const SHORTS_MAX_S = 60;
export const PREVIEW_MAX_PCT = 15;

// Captured 2026-12-13 from www.youtube.com/feed/history (fixture youtube.json): videos are lockupViewModel tiles; the
// duration is a thumbnail badge and the watched share a progress-bar overlay. Shorts sit in reelShelfRenderer shelves.
interface Overlay {
  thumbnailBottomOverlayViewModel?: {
    progressBar?: { thumbnailOverlayProgressBarViewModel?: { startPercent?: number } };
    badges?: { thumbnailBadgeViewModel?: { text?: string } }[];
  };
}
interface Lockup {
  contentId?: string;
  contentType?: string;
  metadata?: { lockupMetadataViewModel?: { title?: { content?: string } } };
  contentImage?: { thumbnailViewModel?: { overlays?: Overlay[] } };
}

export function seconds(length: string | undefined): number | null {
  if (!length || !/^\d+(:\d{1,2}){0,2}$/.test(length)) return null;
  return length.split(':').reduce((acc, part) => acc * 60 + Number(part), 0);
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * English history section headers ("Today", "Monday", "Nov 28", "28 Nov 2025") -> that calendar day of the browser as
 * UTC midnight, or null if unknown.
 */
export function sectionDay(header: string, now: Date): Date | null {
  const h = header.trim().toLowerCase();
  const back = (n: number) => new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() - n));
  if (h === 'today') return back(0);
  if (h === 'yesterday') return back(1);
  const wd = WEEKDAYS.indexOf(h);
  if (wd >= 0) return back(((now.getDay() - wd + 7) % 7) || 7);
  const m = /^(?:([a-z]{3})[a-z]* (\d{1,2})|(\d{1,2}) ([a-z]{3})[a-z]*)(?:,? (\d{4}))?$/.exec(h);
  if (!m) return null;
  const month = MONTHS.indexOf((m[1] ?? m[4])!);
  if (month < 0) return null;
  const date = Number(m[2] ?? m[3]);
  let year = m[5] ? Number(m[5]) : now.getFullYear();
  if (!m[5] && Date.UTC(year, month, date) > back(0).getTime()) year--;
  return new Date(Date.UTC(year, month, date));
}

/** Walks ytInitialData of /feed/history into dated videos. */
export function historyFromPage(data: unknown, profileHash: string, now: Date): SvodItem[] {
  const out: SvodItem[] = [];
  const tabs = (data as { contents?: { twoColumnBrowseResultsRenderer?: { tabs?: unknown[] } } })?.contents?.twoColumnBrowseResultsRenderer?.tabs ?? [];
  for (const tab of tabs as { tabRenderer?: { content?: { sectionListRenderer?: { contents?: unknown[] } } } }[]) {
    for (const section of (tab.tabRenderer?.content?.sectionListRenderer?.contents ?? []) as { itemSectionRenderer?: { header?: { itemSectionHeaderRenderer?: { title?: { simpleText?: string; runs?: { text?: string }[] } } }; contents?: { lockupViewModel?: Lockup }[] } }[]) {
      const isr = section.itemSectionRenderer;
      if (!isr) continue;
      const title = isr.header?.itemSectionHeaderRenderer?.title;
      const day = sectionDay(title?.simpleText ?? title?.runs?.map((r) => r.text).join('') ?? '', now);
      for (const c of isr.contents ?? []) {
        const v = c.lockupViewModel; // reelShelfRenderer (Shorts shelves) is skipped outright
        if (!v?.contentId || v.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO') continue;
        const bottom = v.contentImage?.thumbnailViewModel?.overlays?.map((o) => o.thumbnailBottomOverlayViewModel).find(Boolean);
        const length = seconds(bottom?.badges?.map((b) => b.thumbnailBadgeViewModel?.text).find(Boolean));
        if (length != null && length <= SHORTS_MAX_S) continue;
        const pct = bottom?.progressBar?.thumbnailOverlayProgressBarViewModel?.startPercent ?? null;
        if (pct != null && pct < PREVIEW_MAX_PCT) continue;
        // Never "now" instead: the same play would come back as a new one on every run.
        if (!day) throw new SchemaDriftError([{ path: 'itemSectionHeaderRenderer.title', message: 'not an English day header' }], shape(isr.header));
        out.push({
          provider: 'youtube',
          providerItemId: v.contentId,
          profileHash,
          kind: 'movie',
          title: v.metadata?.lockupMetadataViewModel?.title?.content ?? v.contentId,
          watchedAt: day.toISOString(),
          precision: 'day_only',
          status: pct == null || pct >= 80 ? 'completed' : 'in_progress',
          progressPct: pct,
        });
      }
    }
  }
  return out;
}

/**
 * The history page's own initial state: zero requests. The YouTube Data API v3 stopped exposing watch history in
 * 2016, and continuation pages need YouTube's internal POST API, which the read-only guard does not allow, so only
 * the first page (recent days) is read. Run it often enough (the normal 6–12 h cadence is fine).
 */
export const youtube: Tier1Adapter = {
  provider: 'youtube',
  tier: 1,
  profile: () => pageValue(PROVIDERS.youtube!.profile) ?? (pageValue('ytcfg.data_.LOGGED_IN') === 'true' ? 'default' : null),
  async *history(ctx): AsyncIterable<HistoryPage> {
    if (!globalThis.location?.pathname?.startsWith('/feed/history')) return;
    yield { items: historyFromPage((globalThis as { ytInitialData?: unknown }).ytInitialData, ctx.profileHash, ctx.now), next: null };
  },
};
