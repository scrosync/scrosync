const VARIANTS = {
  primary: 'bg-accent text-onaccent hover:bg-[#ffc95a]',
  outline: 'border border-white/20 text-text hover:border-white/45 hover:bg-white/5',
};
const SIZES = { md: 'min-h-13 px-7 py-3 text-base', sm: 'min-h-11 px-5 py-2 text-[15px]' };

export function ButtonLink({ href, children, variant = 'primary', size = 'md', className = '' }: {
  href: string;
  children: React.ReactNode;
  variant?: keyof typeof VARIANTS;
  size?: keyof typeof SIZES;
  className?: string;
}) {
  return (
    <a
      href={href}
      className={`inline-flex items-center justify-center rounded-full text-center font-bold sm:whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent ${VARIANTS[variant]} ${SIZES[size]} ${className}`}
    >
      {children}
    </a>
  );
}

export function TextLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} className="font-semibold text-accent underline decoration-accent/40 underline-offset-4 hover:decoration-accent">
      {children}
    </a>
  );
}

/** One question per row. Works without scripts. */
export function Faq({ items }: { items: { q: string; a: React.ReactNode }[] }) {
  return (
    <div className="divide-y divide-border border-y border-border">
      {items.map(({ q, a }) => (
        <details key={q} className="group">
          <summary className="flex min-h-16 cursor-pointer list-none items-center justify-between gap-6 py-4 text-lg font-bold focus-visible:outline-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
            {q}
            <span aria-hidden className="text-2xl leading-none font-medium text-muted transition-transform group-open:rotate-45 motion-reduce:transition-none">
              +
            </span>
          </summary>
          <div className="max-w-[62ch] space-y-3 pb-6 leading-7 text-muted">{a}</div>
        </details>
      ))}
    </div>
  );
}
