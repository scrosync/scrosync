import { Text, type TextProps } from 'react-native';
import { cn } from '@/lib/cn';
import type { Weight } from './theme';

export type Variant = 'largeTitle' | 'title' | 'hero' | 'section' | 'headline' | 'body' | 'sub' | 'label' | 'tab';
export type Tone = 'text' | 'muted' | 'link' | 'onAccent' | 'onDanger' | 'danger' | 'good' | 'warn' | 'white' | 'bg';

const VARIANT: Record<Variant, string> = {
  largeTitle: 'text-large-title',
  title: 'text-title',
  hero: 'text-hero',
  section: 'text-section',
  headline: 'text-headline',
  body: 'text-body',
  sub: 'text-sub',
  label: 'text-label uppercase',
  tab: 'text-tab',
};

const DEFAULT_WEIGHT: Record<Variant, Weight> = {
  largeTitle: 800,
  title: 800,
  hero: 800,
  section: 700,
  headline: 700,
  body: 500,
  sub: 400,
  label: 700,
  tab: 600,
};

const WEIGHT: Record<Weight, string> = {
  400: 'font-manrope',
  500: 'font-manrope-medium',
  600: 'font-manrope-semibold',
  700: 'font-manrope-bold',
  800: 'font-manrope-extrabold',
};

const TONE: Record<Tone, string> = {
  text: 'text-text',
  muted: 'text-muted',
  link: 'text-link',
  onAccent: 'text-on-accent',
  onDanger: 'text-on-danger',
  danger: 'text-danger',
  good: 'text-good',
  warn: 'text-warn',
  white: 'text-white',
  bg: 'text-bg',
};

export function Txt({ variant = 'body', tone = 'text', weight, center, className, children, ...rest }: TextProps & {
  variant?: Variant; tone?: Tone; weight?: Weight; center?: boolean;
}) {
  const classes = cn(
    VARIANT[variant],
    WEIGHT[weight ?? DEFAULT_WEIGHT[variant]],
    TONE[tone],
    center && 'text-center',
    className,
  );
  return (
    <Text {...rest} className={classes}>
      {children}
    </Text>
  );
}
