import type { LucideIcon } from 'lucide-react';

type ButtonLinkProps = {
  href: string;
  children: React.ReactNode;
  variant?: 'primary' | 'outline' | 'ghost';
  icon?: LucideIcon;
  className?: string;
};

export function ButtonLink({
  href,
  children,
  variant = 'primary',
  icon: Icon,
  className = '',
}: ButtonLinkProps) {
  const base =
    'inline-flex items-center justify-center gap-2 rounded-full px-6 text-[15px] font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';
  const variants = {
    primary: 'h-14 bg-accent text-onaccent hover:bg-[#ffc95a]',
    outline: 'h-14 border border-border text-accent hover:border-accent/50 hover:bg-accent/10',
    ghost: 'h-10 text-muted hover:text-text',
  };
  return (
    <a href={href} className={`${base} ${variants[variant]} ${className}`}>
      {Icon ? <Icon aria-hidden className="size-[18px]" strokeWidth={2.2} /> : null}
      {children}
    </a>
  );
}

export function Eyebrow({ children, center = false }: { children: React.ReactNode; center?: boolean }) {
  return (
    <span
      className={`inline-flex items-center gap-2 rounded-full border border-accent/25 bg-accent/12 px-3.5 py-1.5 text-[11px] font-bold tracking-[0.14em] text-accent uppercase ${
        center ? 'mx-auto' : ''
      }`}
    >
      <span className="size-1.5 rounded-full bg-accent" />
      {children}
    </span>
  );
}

export function Pill({
  children,
  dot,
  icon: Icon,
  className = '',
}: {
  children: React.ReactNode;
  dot?: string;
  icon?: LucideIcon;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex h-10 items-center gap-2 rounded-full border border-border bg-surface2 px-4 text-sm font-semibold text-text ${className}`}
    >
      {dot ? <span className="size-2 rounded-full" style={{ background: dot }} /> : null}
      {Icon ? <Icon aria-hidden className="size-4 text-accent" strokeWidth={2.2} /> : null}
      {children}
    </span>
  );
}

export function CodePill({ children }: { children: React.ReactNode }) {
  return (
    <code className="inline-flex h-11 items-center rounded-full border border-border bg-[#0F0F12] px-5 font-mono text-[13px] font-semibold text-accent">
      {children}
    </code>
  );
}
