import { useColorScheme, type TextStyle } from 'react-native';

// Design tokens: design/figcraft/SPEC.md §1 (Cinema direction, P1 Amber Marquee, T3 Manrope round).
const dark = {
  mode: 'dark' as 'dark' | 'light',
  bg: '#0B0B0D',
  surface: '#17171B',
  surface2: '#232329',
  text: '#F4F4F5',
  muted: '#9A9AA3',
  border: '#2A2A31',
  accent: '#F5B841',
  onAccent: '#1A1200',
  link: '#F5B841',
  good: '#4ADE80',
  warn: '#FBBF24',
  danger: '#F87171',
};

const light: Theme = {
  mode: 'light',
  bg: '#F7F6F3',
  surface: '#FFFFFF',
  surface2: '#ECEAE5',
  text: '#141416',
  muted: '#6A6A72',
  border: '#E2E0DA',
  accent: '#F2B33D',
  onAccent: '#1A1200',
  link: '#A86A00',
  good: '#15803D',
  warn: '#B45309',
  danger: '#DC2626',
};

export type Theme = typeof dark;

export function useTheme(): Theme {
  return useColorScheme() === 'light' ? light : dark;
}

/** '#RRGGBB' at opacity a (0-1) as '#RRGGBBAA'. */
export function alpha(hex: string, a: number): string {
  return hex.slice(0, 7) + Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16).padStart(2, '0');
}

export type Weight = 400 | 500 | 600 | 700 | 800;

// Custom fonts ignore fontWeight on Android, so each weight is its own family.
export const FONT: Record<Weight, string> = {
  400: 'Manrope_400Regular',
  500: 'Manrope_500Medium',
  600: 'Manrope_600SemiBold',
  700: 'Manrope_700Bold',
  800: 'Manrope_800ExtraBold',
};

export const TYPE = {
  largeTitle: { fontSize: 34, lineHeight: 40, weight: 800 },
  title: { fontSize: 30, lineHeight: 36, weight: 800 },
  hero: { fontSize: 32, lineHeight: 38, weight: 800 },
  section: { fontSize: 20, lineHeight: 26, weight: 700 },
  headline: { fontSize: 16, lineHeight: 22, weight: 700 },
  body: { fontSize: 15, lineHeight: 21, weight: 500 },
  sub: { fontSize: 13, lineHeight: 18, weight: 400 },
  label: { fontSize: 12, lineHeight: 16, weight: 700, letterSpacing: 1.5, textTransform: 'uppercase' },
  tab: { fontSize: 10.5, lineHeight: 13, weight: 600 },
} satisfies Record<string, Pick<TextStyle, 'fontSize' | 'lineHeight' | 'letterSpacing' | 'textTransform'> & { weight: Weight }>;

export type Variant = keyof typeof TYPE;

export const SPACE = { margin: 20, gap: 16, section: 24 } as const;
export const RADIUS = { card: 24, poster: 16, thumb: 10, tile: 10, sheet: 28, pill: 999 } as const;
