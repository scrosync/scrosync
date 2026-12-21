import { useCSSVariable, useUniwind } from 'uniwind';

export type Weight = 400 | 500 | 600 | 700 | 800;

const DARK = {
  bg: '#0B0B0D',
  surface: '#17171B',
  surface2: '#232329',
  text: '#F4F4F5',
  muted: '#9A9AA3',
  border: '#2A2A31',
  accent: '#F5B841',
  onAccent: '#1A1200',
  onDanger: '#1A1200',
  link: '#F5B841',
  good: '#4ADE80',
  warn: '#FBBF24',
  danger: '#F87171',
  tileRed: '#E5484D',
  tileBlue: '#3B82F6',
  tileGreen: '#10B981',
  tileOrange: '#F59E0B',
  tileGray: '#6B7280',
  tileViolet: '#8B5CF6',
};

const LIGHT: typeof DARK = {
  bg: '#F7F6F3',
  surface: '#FFFFFF',
  surface2: '#ECEAE5',
  text: '#141416',
  muted: '#6A6A72',
  border: '#E2E0DA',
  accent: '#F2B33D',
  onAccent: '#1A1200',
  onDanger: '#FFFFFF',
  link: '#A86A00',
  good: '#15803D',
  warn: '#B45309',
  danger: '#DC2626',
  tileRed: '#E5484D',
  tileBlue: '#3B82F6',
  tileGreen: '#10B981',
  tileOrange: '#F59E0B',
  tileGray: '#6B7280',
  tileViolet: '#8B5CF6',
};

export type Theme = typeof DARK & { mode: 'dark' | 'light' };
export type TileTone = 'accent' | 'good' | 'danger' | 'muted' | 'red' | 'blue' | 'green' | 'orange' | 'gray' | 'violet';

const VARS = [
  '--color-bg',
  '--color-surface',
  '--color-surface-2',
  '--color-text',
  '--color-muted',
  '--color-border',
  '--color-accent',
  '--color-on-accent',
  '--color-link',
  '--color-good',
  '--color-warn',
  '--color-danger',
  '--color-tile-red',
  '--color-tile-blue',
  '--color-tile-green',
  '--color-tile-orange',
  '--color-tile-gray',
  '--color-tile-violet',
  '--color-on-danger',
] as const;

/**
 * Theme values for props that take plain colours (Lucide icons, React Navigation, SVG fades, artwork).
 * Styling itself uses Uniwind classes; this hook reads the same CSS variables.
 */
export function useTheme(): Theme {
  const { theme } = useUniwind();
  const mode = theme === 'light' ? 'light' : 'dark';
  const base = mode === 'light' ? LIGHT : DARK;
  const raw = useCSSVariable([...VARS]) as (string | number | undefined)[];
  const c = (i: number, fallback: string) => (raw[i] == null ? fallback : String(raw[i]));
  return {
    mode,
    bg: c(0, base.bg),
    surface: c(1, base.surface),
    surface2: c(2, base.surface2),
    text: c(3, base.text),
    muted: c(4, base.muted),
    border: c(5, base.border),
    accent: c(6, base.accent),
    onAccent: c(7, base.onAccent),
    link: c(8, base.link),
    good: c(9, base.good),
    warn: c(10, base.warn),
    danger: c(11, base.danger),
    tileRed: c(12, base.tileRed),
    tileBlue: c(13, base.tileBlue),
    tileGreen: c(14, base.tileGreen),
    tileOrange: c(15, base.tileOrange),
    tileGray: c(16, base.tileGray),
    tileViolet: c(17, base.tileViolet),
    onDanger: c(18, base.onDanger),
  };
}

/** '#RRGGBB' at opacity a (0-1) as '#RRGGBBAA'. */
export function alpha(hex: string, a: number): string {
  return hex.slice(0, 7) + Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16).padStart(2, '0');
}
