'use client';

import { useEffect, useRef, useState } from 'react';
import { TRIAL_URL } from '@/lib/site';
import { ButtonLink } from './ui';

/** Phone and tablet menu. Escape closes it and puts the focus back on the button. */
export function Menu({ links }: { links: readonly (readonly [string, string])[] }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <div className="lg:hidden">
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls="site-menu"
        onClick={() => setOpen(!open)}
        className="min-h-11 rounded-full px-4 text-base font-semibold hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-accent"
      >
        {open ? 'Close' : 'Menu'}
      </button>
      <nav id="site-menu" aria-label="Main" hidden={!open} className="absolute inset-x-0 top-full border-b border-border bg-bg px-5 pt-2 pb-6 sm:px-8">
        <ul>
          {links.map(([label, href]) => (
            <li key={label}>
              <a href={href} onClick={() => setOpen(false)} className="block border-b border-border py-4 text-xl font-semibold focus-visible:outline-2 focus-visible:outline-accent">
                {label}
              </a>
            </li>
          ))}
        </ul>
        <ButtonLink href={TRIAL_URL} className="mt-6 w-full sm:hidden">
          Start free trial
        </ButtonLink>
      </nav>
    </div>
  );
}
