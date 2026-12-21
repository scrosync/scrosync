import {
  BatteryFull,
  BookmarkPlus,
  CalendarDays,
  Check,
  ChevronLeft,
  CirclePlay,
  CircleUser,
  Ellipsis,
  House,
  Library,
  Play,
  Search,
  Share,
  Signal,
  Star,
  Wifi,
} from 'lucide-react';
import { Poster } from './poster';

function PhoneFrame({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return (
    <div
      className={`relative h-[844px] w-[390px] shrink-0 overflow-hidden rounded-[44px] border-[8px] border-[#0C0C0E] bg-bg shadow-[0_36px_90px_rgba(0,0,0,0.55)] ${className}`}
    >
      {children}
    </div>
  );
}

function StatusBar() {
  return (
    <div className="flex items-center justify-between px-7 pt-3 text-text">
      <span className="text-[15px] font-semibold">9:41</span>
      <span className="flex items-center gap-1.5">
        <Signal aria-hidden className="size-4" strokeWidth={2.4} />
        <Wifi aria-hidden className="size-4" strokeWidth={2.4} />
        <BatteryFull aria-hidden className="size-5" strokeWidth={2} />
      </span>
    </div>
  );
}

const TABS = [
  { label: 'Home', icon: House },
  { label: 'Search', icon: Search },
  { label: 'Library', icon: Library },
  { label: 'You', icon: CircleUser },
];

function TabBar({ active = 0 }: { active?: number }) {
  return (
    <div className="absolute inset-x-[18px] bottom-[18px] flex h-[66px] items-center rounded-full border border-white/10 bg-surface/95 px-2 shadow-[0_10px_30px_rgba(0,0,0,0.35)]">
      {TABS.map((tab, i) => {
        const Icon = tab.icon;
        const on = i === active;
        return (
          <div key={tab.label} className="flex flex-1 flex-col items-center gap-0.5">
            <Icon aria-hidden className={`size-6 ${on ? 'text-accent' : 'text-muted'}`} strokeWidth={on ? 2.4 : 2} />
            <span className={`text-[10.5px] font-semibold ${on ? 'text-accent' : 'text-muted'}`}>{tab.label}</span>
          </div>
        );
      })}
    </div>
  );
}

export function PhoneHome({ className = '' }: { className?: string }) {
  return (
    <PhoneFrame className={className}>
      <StatusBar />
      <div className="flex items-end justify-between px-5 pt-3">
        <div>
          <p className="text-[13px] text-muted">Good evening</p>
          <h3 className="text-[32px] font-extrabold leading-tight tracking-tight">Tonight</h3>
        </div>
        <span className="flex size-10 items-center justify-center rounded-full bg-accent text-sm font-extrabold text-onaccent">
          S
        </span>
      </div>

      <div className="mx-5 mt-4">
        <Poster seed={0} className="h-[230px]">
          <div className="absolute inset-x-4 bottom-3">
            <p className="text-[10px] font-bold tracking-[0.16em] text-accent uppercase">Continue</p>
            <p className="mt-1 text-[24px] font-extrabold text-white">Harbor Lights</p>
            <p className="text-[13px] text-white/80">S2 · E5 · The Undertow</p>
            <div className="mt-3 flex items-end justify-between gap-3">
              <div className="h-1 flex-1 overflow-hidden rounded-full bg-white/20">
                <div className="h-full w-[62%] rounded-full bg-accent" />
              </div>
              <span className="inline-flex h-9 items-center gap-1 rounded-full bg-accent px-3 text-[13px] font-bold text-onaccent">
                <Play aria-hidden className="size-3.5 fill-current" /> Resume
              </span>
            </div>
          </div>
        </Poster>
      </div>

      <div className="mx-5 mt-5 flex items-center justify-between">
        <h4 className="text-[19px] font-extrabold">Up next</h4>
        <span className="text-[13px] font-semibold text-accent">All</span>
      </div>
      <div className="mx-5 mt-2 space-y-2">
        {[
          ['Northbound', 'S1 · E8 · Whiteout', 3],
          ['Glass Orchard', 'S3 · E1 · First Frost', 4],
        ].map(([title, sub, seed]) => (
          <div key={title as string} className="flex items-center gap-3">
            <Poster seed={seed as number} className="h-[52px] w-[36px] shrink-0 rounded-lg" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-bold">{title as string}</p>
              <p className="truncate text-xs text-muted">{sub as string}</p>
            </div>
            <Ellipsis aria-hidden className="size-5 text-muted" />
          </div>
        ))}
      </div>

      <div className="mx-5 mt-4 flex items-center justify-between">
        <h4 className="text-[19px] font-extrabold">This week</h4>
        <span className="flex items-center gap-1 text-[13px] font-semibold text-accent">
          Calendar <CalendarDays aria-hidden className="size-3.5" />
        </span>
      </div>
      <div className="mx-5 mt-2 grid grid-cols-2 gap-2">
        {[
          ['Today · Mon 14', 'Northbound', 'S1 · E9 · Thaw', 3],
          ['Thu 17', 'Glass Orchard', 'S3 · E2 · Grafting', 4],
        ].map(([day, show, ep, seed]) => (
          <div key={show} className="flex gap-2 rounded-2xl bg-surface p-2.5">
            <Poster seed={seed as number} className="h-[52px] w-[36px] shrink-0 rounded-lg" />
            <div className="min-w-0">
              <p className="truncate text-[10px] font-bold text-accent">{day}</p>
              <p className="truncate text-xs font-bold">{show}</p>
              <p className="truncate text-[10px] text-muted">{ep}</p>
            </div>
          </div>
        ))}
      </div>
      <TabBar active={0} />
    </PhoneFrame>
  );
}

export function PhoneItem({ className = '' }: { className?: string }) {
  return (
    <PhoneFrame className={className}>
      <div className="relative">
        <Poster seed={0} className="h-[330px] rounded-none">
          <div className="absolute inset-x-4 top-11 flex items-center justify-between">
            <span className="flex size-9 items-center justify-center rounded-full bg-black/45 backdrop-blur">
              <ChevronLeft aria-hidden className="size-5 text-white" />
            </span>
            <span className="flex size-9 items-center justify-center rounded-full bg-black/45 backdrop-blur">
              <Share aria-hidden className="size-4 text-white" />
            </span>
          </div>
          <div className="absolute inset-x-4 bottom-4">
            <p className="text-[10px] font-bold tracking-[0.16em] text-accent uppercase">Show · 2024 · Drama, Mystery</p>
            <h3 className="mt-1 text-[30px] font-extrabold leading-tight text-white">Harbor Lights</h3>
          </div>
        </Poster>
      </div>
      <div className="px-5 pt-4">
        <div className="flex items-center gap-3 text-[12px] text-muted">
          <span className="font-bold text-accent">★ 8.0</span>
          <span>2024</span>
          <span>52 min</span>
          <span>2 seasons</span>
        </div>
        <p className="mt-2 text-[13px] leading-5 text-muted">
          A lighthouse keeper uncovers a signal that should not exist. Watching · 13 episodes · last 12 Dec.
        </p>
        <div className="mt-3 flex items-center gap-3">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-border">
            <div className="h-full w-[72%] rounded-full bg-accent" />
          </div>
          <span className="text-[11px] font-semibold text-muted">13 / 18</span>
        </div>
        <div className="mt-3 flex gap-2">
          <button className="flex h-11 flex-1 items-center justify-center gap-2 rounded-full bg-accent text-sm font-bold text-onaccent">
            <Check aria-hidden className="size-4" strokeWidth={2.5} /> Watched to here
          </button>
          <button className="flex h-11 items-center justify-center gap-2 rounded-full bg-surface2 px-4 text-sm font-semibold">
            <BookmarkPlus aria-hidden className="size-4" /> Save
          </button>
        </div>
        <div className="mt-5 flex items-center justify-between">
          <h4 className="text-[17px] font-extrabold">Season 2</h4>
          <span className="text-xs text-muted">4 of 8 watched</span>
        </div>
        <div className="mt-2 space-y-1">
          {[
            ['5', 'The Undertow', false],
            ['6', 'Ballast', false],
            ['7', 'Night Ferry', false],
          ].map(([num, name, watched]) => (
            <div key={num as string} className="flex items-center gap-3 rounded-xl px-1 py-2">
              <span className="flex size-8 items-center justify-center rounded-lg bg-surface2 text-xs font-bold text-muted">
                {num as string}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{name as string}</p>
                <p className="text-[11px] text-muted">{watched ? 'Watched' : 'Not watched'}</p>
              </div>
              <CirclePlay aria-hidden className="size-5 text-accent" />
            </div>
          ))}
        </div>
      </div>
    </PhoneFrame>
  );
}

export function PhoneLibrary({ className = '' }: { className?: string }) {
  const items = [
    ['Harbor Lights', 'Watching · 72%', 0],
    ['The Long Orbit', 'Watching · 38%', 1],
    ['Paper Kingdoms', 'Watching · 12%', 2],
    ['Northbound', 'Watching · 70%', 3],
    ['Glass Orchard', 'Completed', 4],
    ['Copper Sky', 'Completed', 5],
  ];
  return (
    <PhoneFrame className={className}>
      <StatusBar />
      <div className="flex items-center justify-between px-5 pt-3">
        <h3 className="text-[32px] font-extrabold tracking-tight">Library</h3>
        <span className="flex size-10 items-center justify-center rounded-full bg-surface2 text-accent">
          <Star aria-hidden className="size-4" />
        </span>
      </div>
      <div className="mx-5 mt-4 grid grid-cols-3 rounded-full bg-surface2 p-1 text-center text-sm font-semibold">
        <span className="rounded-full bg-surface py-2 shadow">Shows</span>
        <span className="py-2 text-muted">Movies</span>
        <span className="py-2 text-muted">Lists</span>
      </div>
      <div className="mx-5 mt-3 flex gap-2 overflow-hidden text-xs font-semibold">
        <span className="rounded-full bg-accent px-3 py-1.5 text-onaccent">Watching</span>
        <span className="rounded-full bg-surface2 px-3 py-1.5 text-text">Watchlist</span>
        <span className="rounded-full bg-surface2 px-3 py-1.5 text-text">Completed</span>
      </div>
      <div className="mx-5 mt-4 grid grid-cols-3 gap-2.5">
        {items.map(([title, sub, seed]) => (
          <div key={title as string}>
            <Poster seed={seed as number} className="aspect-[2/3]" />
            <p className="mt-1.5 truncate text-[11px] font-semibold">{title as string}</p>
            <p className="truncate text-[10px] text-muted">{sub as string}</p>
          </div>
        ))}
      </div>
      <TabBar active={2} />
    </PhoneFrame>
  );
}
