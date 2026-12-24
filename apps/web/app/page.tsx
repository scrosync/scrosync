import calendar from '@/assets/shots/calendar.webp';
import home from '@/assets/shots/home.webp';
import show from '@/assets/shots/show.webp';
import stats from '@/assets/shots/stats.webp';
import { PriceList } from '@/components/prices';
import { Shot } from '@/components/shot';
import { SiteFooter, SiteHeader } from '@/components/site';
import { ButtonLink, Faq, TextLink } from '@/components/ui';
import { GITHUB_URL, PRICES, SELF_HOST_DOCS_URL, TRIAL_URL } from '@/lib/site';

/** What each service gives. Keep it in step with the adapters and apps/docs/content/docs/svod.mdx. */
const SERVICES = [
  { name: 'Netflix', plays: 'Full history', stopped: 'No' },
  { name: 'Prime Video', plays: 'Full history', stopped: 'No' },
  { name: 'Crunchyroll', plays: 'Full history', stopped: 'Yes' },
  { name: 'YouTube', plays: 'History page, by day', stopped: 'Yes' },
  { name: 'JioHotstar', plays: 'From the day you connect', stopped: 'Yes' },
  { name: 'Apple TV+', plays: 'From the day you connect', stopped: 'Yes' },
];

const SYNC = [
  { names: 'Plex, Jellyfin, Emby', what: 'Plays and resume points, both ways' },
  { names: 'Trakt, SIMKL', what: 'Plays and resume points, both ways' },
  { names: 'Stremio', what: 'Watched and resume points both ways. Your lists show up as catalogs.' },
  { names: 'AniList', what: 'Episode counts, both ways' },
  { names: 'Kodi, mpv', what: 'Plays, into ScroSync' },
];

const MODES = [
  {
    name: 'Hybrid',
    note: 'Default',
    points: [
      'The server can read which titles you watched and when.',
      'Your notes are encrypted on your device first.',
      'Everything works, including Stremio, media servers and trackers.',
    ],
  },
  {
    name: 'Strict E2EE',
    note: 'You turn it on',
    points: [
      'Your history is encrypted on your device. The server cannot read it.',
      'Stremio, media servers and trackers are off, because they need the server.',
      'If you lose the passphrase, nobody can recover the data.',
    ],
  },
];

const FAQ = [
  {
    q: 'Does ScroSync see my streaming password?',
    a: 'No. You sign in on the service’s own page. The session stays on your device and never goes to our server.',
  },
  {
    q: 'Can a service stop working?',
    a: 'Yes. These services have no official API for watch history, so ScroSync reads the page you can open yourself. When a service changes that page, its sync pauses until we update ScroSync. Everything already in your library stays.',
  },
  {
    q: 'Do I need a TMDB account?',
    a: 'No. Titles come from Wikidata, TVmaze and Wikipedia. You can add your own free TMDB token in Settings for posters, search and better matching.',
  },
  {
    q: 'Which devices does it run on?',
    a: 'iPhone, Android and the web. On the web, streaming services need the ScroSync extension for Chrome or Firefox.',
  },
  {
    q: 'What happens after the trial?',
    a: 'Sync stops until you choose a plan. Your library stays on your device, and you can still export it or delete your account.',
  },
];

const wrap = 'mx-auto max-w-[1240px] px-5 sm:px-8';
const h2 = 'text-[2rem] leading-[1.12] font-extrabold tracking-tight text-balance sm:text-5xl';
const body = 'text-lg leading-8 text-muted';

export default function Home() {
  return (
    <>
      <SiteHeader />
      <main>
        <section className="overflow-hidden border-b border-border">
          <div className={`${wrap} grid items-start gap-x-16 gap-y-14 pt-14 sm:pt-20 lg:grid-cols-[1.35fr_1fr] lg:pt-24`}>
            <div className="lg:self-center lg:pb-20">
              <h1 className="text-[clamp(2rem,10.2vw,4.5rem)] leading-[1.05] font-extrabold tracking-[-0.035em] text-balance lg:text-[3.6rem] xl:text-7xl">
                One watch history. <br />
                Every screen.
              </h1>
              <p className="mt-6 max-w-[56ch] text-lg leading-8 text-muted sm:text-xl">
                See what you watched on Netflix, Prime Video, JioHotstar, Apple TV+, Crunchyroll and YouTube in one
                library. Keep it in step with Plex, Jellyfin, Emby, Stremio and Trakt.
              </p>
              <div className="mt-9 flex flex-col gap-3 sm:flex-row">
                <ButtonLink href={TRIAL_URL}>Start free trial</ButtonLink>
                <ButtonLink href="#self-host" variant="outline">
                  Self-host free
                </ButtonLink>
              </div>
              <p className="mt-5 text-base text-muted">
                7 days free, no card. Then {PRICES.monthly.usd}/month or {PRICES.annual.usd}/year.
              </p>
            </div>
            <figure className="mx-auto w-full max-w-[400px]">
              <Shot
                src={home}
                priority
                alt="ScroSync home screen: a half-watched episode with a button that opens it in Apple TV+, then the next episode of three other shows."
                className="max-h-[520px] rounded-b-none border-b-0 lg:max-h-[680px]"
              />
            </figure>
          </div>
        </section>

        <section id="services" className="scroll-mt-[72px]">
          <div className={`${wrap} grid gap-x-20 gap-y-12 py-20 lg:grid-cols-[1fr_1.35fr] lg:py-32`}>
            <div>
              <h2 className={h2}>What comes in from each service</h2>
              <p className={`mt-6 ${body}`}>
                You sign in on the service’s own page: inside the app on a phone, or in your browser with our extension
                on a computer. ScroSync then reads your history from there.
              </p>
              <p className={`mt-4 ${body}`}>
                It checks every 6 to 12 hours while ScroSync is open. A long history arrives over several checks.
              </p>
            </div>
            <table className="w-full self-start text-left">
              <thead className="text-sm text-muted">
                <tr className="border-b border-border">
                  <th scope="col" className="pr-3 pb-4 font-semibold">Service</th>
                  <th scope="col" className="pr-3 pb-4 font-semibold">Past plays</th>
                  <th scope="col" className="pb-4 font-semibold">Where you stopped</th>
                </tr>
              </thead>
              <tbody>
                {SERVICES.map((s) => (
                  <tr key={s.name} className="border-b border-border align-baseline">
                    <th scope="row" className="py-5 pr-3 text-base font-bold sm:text-xl">{s.name}</th>
                    <td className="py-5 pr-3 text-[15px] leading-6 sm:text-base">{s.plays}</td>
                    <td className={`py-5 text-[15px] sm:text-base ${s.stopped === 'Yes' ? '' : 'text-muted'}`}>{s.stopped}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="border-y border-border bg-surface">
          <div className={`${wrap} grid items-center gap-x-20 gap-y-12 py-20 lg:grid-cols-[1fr_1.2fr] lg:py-28`}>
            <Shot
              src={show}
              alt="A show in ScroSync, with buttons to mark the next episode watched or resume it in Apple TV+."
              className="mx-auto w-full max-w-[360px]"
            />
            <div>
              <h2 className={h2}>Pick up a show where you left it</h2>
              <p className={`mt-6 max-w-[54ch] ${body}`}>
                Half a season on one service and the rest on Plex? It is one show here, with every episode you watched
                ticked off and the next one on top. One tap opens it on the streaming service you last used: the exact
                episode if you stopped halfway, the show’s page if not.
              </p>
            </div>
          </div>
        </section>

        <section id="sync" className="scroll-mt-[72px]">
          <div className={`${wrap} py-20 lg:py-32`}>
            <h2 className={`max-w-[18ch] ${h2}`}>Works with what you already run</h2>
            <dl className="mt-12 border-t border-border lg:mt-16">
              {SYNC.map((s) => (
                <div key={s.names} className="grid gap-x-10 gap-y-1 border-b border-border py-6 lg:grid-cols-[1.5fr_1fr] lg:items-baseline lg:py-8">
                  <dt className="text-3xl font-extrabold tracking-tight sm:text-5xl">{s.names}</dt>
                  <dd className="text-lg leading-7 text-muted">{s.what}</dd>
                </div>
              ))}
            </dl>
            <div className="mt-10 grid gap-x-16 gap-y-6 text-base leading-7 text-muted lg:grid-cols-2">
              <p>
                The server checks these every 15 minutes, day and night. A hosted account reaches your media server over
                the internet, so the media server needs a public address. Ratings come in from Plex and from files. They do
                not go out.
              </p>
              <p>
                Moving from somewhere else? Import files from Trakt, Letterboxd, IMDb or MyDramaList. You can export your
                whole library whenever you want.
              </p>
            </div>
          </div>
        </section>

        <section className="overflow-hidden border-t border-border">
          <div className={`${wrap} grid items-center gap-x-16 gap-y-12 pt-20 lg:grid-cols-[1fr_1.3fr] lg:pt-28`}>
            <div className="lg:pb-28">
              <h2 className={h2}>Know what airs next, and where the hours went</h2>
              <p className={`mt-6 max-w-[48ch] ${body}`}>
                The calendar lists the next 30 days for the shows you follow. Stats add up hours, streaks and genres for
                every year.
              </p>
            </div>
            <div className="grid grid-cols-2 items-start gap-4 sm:gap-8">
              <Shot
                src={calendar}
                sizes="(min-width: 1024px) 310px, 45vw"
                alt="ScroSync calendar with the next episodes of three shows, by date."
                className="max-h-[320px] rounded-b-none border-b-0 max-sm:rounded-t-[22px] sm:max-h-[560px]"
              />
              <Shot
                src={stats}
                sizes="(min-width: 1024px) 310px, 45vw"
                alt="ScroSync stats: hours watched, episodes, movies, streaks and top genres."
                className="mt-14 max-h-[264px] rounded-b-none border-b-0 max-sm:rounded-t-[22px] sm:mt-24 sm:max-h-[464px]"
              />
            </div>
          </div>
        </section>

        <section id="privacy" className="scroll-mt-[72px] border-y border-border bg-surface">
          <div className={`${wrap} py-20 lg:py-32`}>
            <h2 className={`max-w-[20ch] ${h2}`}>You decide what the server can read</h2>
            <div className="mt-12 grid gap-y-12 lg:mt-16 lg:grid-cols-2 lg:divide-x lg:divide-border">
              {MODES.map((m) => (
                <div key={m.name} className="lg:px-16 lg:first:pl-0 lg:last:pr-0">
                  <h3 className="flex flex-wrap items-baseline gap-x-4 text-2xl font-extrabold tracking-tight">
                    {m.name} <span className="text-base font-medium tracking-normal text-muted">{m.note}</span>
                  </h3>
                  <ul className="mt-6 space-y-4 text-lg leading-8 text-muted">
                    {m.points.map((p) => (
                      <li key={p}>{p}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
            <p className="mt-12 max-w-[72ch] text-base leading-7 text-muted">
              No ads and no tracking in either mode. The <TextLink href="/privacy">privacy policy</TextLink> lists every
              piece of data we keep.
            </p>
          </div>
        </section>

        <section id="pricing" className="scroll-mt-[72px]">
          <div className={`${wrap} grid gap-x-20 gap-y-10 py-20 lg:grid-cols-[1fr_1.35fr] lg:py-32`}>
            <div>
              <h2 className={h2}>7 days free, then pick how you pay</h2>
              <p className={`mt-6 ${body}`}>
                We run the server and the updates. Every way to pay gives you the same features. No card for the trial.
              </p>
            </div>
            <div>
              <PriceList />
              <div className="mt-8 flex flex-col gap-x-6 gap-y-4 sm:flex-row sm:items-center">
                <ButtonLink href={TRIAL_URL}>Start free trial</ButtonLink>
                <p className="text-base text-muted">
                  <TextLink href="/pricing">See what is included</TextLink>
                </p>
              </div>
            </div>
          </div>
        </section>

        <section id="self-host" className="scroll-mt-[72px] border-t border-border bg-surface">
          <div className={`${wrap} grid gap-x-20 gap-y-10 py-20 lg:grid-cols-[1fr_1.35fr] lg:py-28`}>
            <div>
              <h2 className={h2}>Or run it yourself for $0</h2>
              <p className={`mt-6 ${body}`}>
                The same app and server on your own machine, with no feature held back. The code is free software under the
                GNU AGPL v3. You need Docker and a domain that points to the machine. The first start builds the server, which
                needs 8 GB of memory and takes a while.
              </p>
              <div className="mt-8">
                <ButtonLink href={SELF_HOST_DOCS_URL} variant="outline">
                  Read the self-hosting guide
                </ButtonLink>
              </div>
            </div>
            <pre className="self-start overflow-x-auto rounded-2xl border border-border bg-bg p-6 font-mono text-sm leading-8 sm:p-8 sm:text-base sm:leading-9">
              <code>
                {GITHUB_URL ? (
                  <>
                    git clone {GITHUB_URL}.git scrosync && cd scrosync{'\n'}
                  </>
                ) : null}
                <span className="text-muted"># writes passwords and keys to .env</span>
                {'\n'}./scripts/init-env.sh scrosync.example.com{'\n\n'}
                <span className="text-muted"># starts everything</span>
                {'\n'}docker compose up -d
              </code>
            </pre>
          </div>
        </section>

        <section className="border-t border-border">
          <div className={`${wrap} grid gap-x-20 gap-y-10 py-20 lg:grid-cols-[1fr_1.9fr] lg:py-32`}>
            <h2 className={h2}>Before you sign up</h2>
            <Faq items={FAQ} />
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
