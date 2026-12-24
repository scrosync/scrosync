import Link from 'next/link';
import { appName } from '@/lib/shared';

export default function HomePage() {
  return (
    <main className="flex flex-1 flex-col items-center justify-center px-6 py-24 text-center">
      <span className="mb-5 rounded-full border border-fd-border bg-fd-secondary px-3 py-1 text-xs font-semibold tracking-widest uppercase text-fd-muted-foreground">
        Docs
      </span>
      <h1 className="max-w-2xl text-4xl font-extrabold tracking-tight sm:text-5xl">{appName}</h1>
      <p className="mt-5 max-w-xl text-lg text-fd-muted-foreground">
        Self-hosted watch history sync across streaming services, media servers, players and trackers.
      </p>
      <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
        <Link
          href="/docs"
          className="rounded-full bg-fd-primary px-5 py-2.5 text-sm font-semibold text-fd-primary-foreground"
        >
          Read the docs
        </Link>
        <Link
          href="/docs/integrations"
          className="rounded-full border border-fd-border px-5 py-2.5 text-sm font-semibold"
        >
          Integrations
        </Link>
      </div>
    </main>
  );
}
