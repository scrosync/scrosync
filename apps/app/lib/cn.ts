import { type ClassValue, clsx } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      color: [
        'bg', 'surface', 'surface-2', 'text', 'muted', 'border', 'accent', 'on-accent', 'on-danger', 'link', 'good',
        'warn', 'danger', 'accent-soft', 'accent-soft-strong', 'accent-muted', 'good-soft', 'warn-soft', 'danger-soft', 'segment-active',
        'border-strong', 'tile-red', 'tile-blue', 'tile-green', 'tile-orange', 'tile-gray', 'tile-violet',
      ],
      text: ['large-title', 'title', 'hero', 'section', 'headline', 'body', 'sub', 'label', 'tab'],
      font: ['manrope', 'manrope-medium', 'manrope-semibold', 'manrope-bold', 'manrope-extrabold'],
      radius: ['card', 'poster', 'thumb', 'pill', 'sheet', 'tile'],
    },
  },
});

/** Merge Uniwind utility classes with the app's design tokens; the later class wins conflicts. */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
