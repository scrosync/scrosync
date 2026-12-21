import type { ReactNode } from 'react';
import { Image } from 'expo-image';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { cn } from '@/lib/cn';
import { Icon, type IconName } from './Icon';
import { Txt } from './Text';
import { useTheme, type TileTone } from './theme';

type CardTone = 'surface' | 'surface2' | 'accent' | 'danger';

const CARD_TONE: Record<CardTone, string> = {
  surface: 'bg-surface',
  surface2: 'bg-surface-2',
  accent: 'bg-accent-soft',
  danger: 'bg-danger-soft',
};

export function Card({ children, className, tone = 'surface', padded = true, onPress, accessibilityLabel, style }: {
  children: ReactNode; className?: string; tone?: CardTone; padded?: boolean; onPress?: () => void; accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const classes = cn(
    'overflow-hidden rounded-card',
    padded && 'gap-2.5 p-4',
    CARD_TONE[tone],
    className,
  );
  if (!onPress) return <View style={style} className={classes}>{children}</View>;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={accessibilityLabel} style={style} className={`${classes} active:opacity-80`}>
      {children}
    </Pressable>
  );
}

export function Divider({ inset = 0 }: { inset?: number }) {
  return <View className="bg-border" style={{ height: StyleSheet.hairlineWidth, marginLeft: inset }} />;
}

const TILE_BG: Record<TileTone, string> = {
  accent: 'bg-accent',
  good: 'bg-good',
  danger: 'bg-danger',
  muted: 'bg-surface-2',
  red: 'bg-tile-red',
  blue: 'bg-tile-blue',
  green: 'bg-tile-green',
  orange: 'bg-tile-orange',
  gray: 'bg-tile-gray',
  violet: 'bg-tile-violet',
};

/** Settings/list row: optional icon tile, title, sub, right slot. Group rows in <Card padded={false}> with <Divider inset={58} />. */
export function ListRow({ title, sub, icon, tile = 'accent', right, onPress, destructive }: {
  title: string; sub?: string | null; icon?: IconName; tile?: TileTone; right?: 'chevron' | ReactNode; onPress?: () => void; destructive?: boolean;
}) {
  const t = useTheme();
  const tileFg: Record<TileTone, string> = {
    accent: t.onAccent,
    good: t.bg,
    danger: t.bg,
    muted: t.text,
    red: '#FFFFFF',
    blue: '#FFFFFF',
    green: '#FFFFFF',
    orange: '#FFFFFF',
    gray: '#FFFFFF',
    violet: '#FFFFFF',
  };
  const content = (
    <>
      {icon ? (
        <View className={`h-[30px] w-[30px] items-center justify-center rounded-lg ${TILE_BG[tile]}`}>
          <Icon name={icon} size={18} color={tileFg[tile]} strokeWidth={2.2} />
        </View>
      ) : null}
      <View className="min-w-0 flex-1 gap-0.5">
        <Txt tone={destructive ? 'danger' : 'text'} numberOfLines={1} weight={500} className="text-[16px]">{title}</Txt>
        {sub ? <Txt variant="sub" tone="muted" numberOfLines={2}>{sub}</Txt> : null}
      </View>
      {right === 'chevron' ? (
        <Icon name="chevron-right" size={18} color={t.muted} />
      ) : typeof right === 'string' ? (
        <Txt tone="muted" numberOfLines={2} className="max-w-[55%] text-right">{right}</Txt>
      ) : (
        right
      )}
    </>
  );
  const base = cn('flex-row items-center gap-3 px-4 py-2', sub ? 'min-h-[62px]' : 'min-h-[50px]');
  if (!onPress) return <View className={base}>{content}</View>;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" className={cn(base, 'active:opacity-70')}>
      {content}
    </Pressable>
  );
}

export function Progress({ pct, height = 4 }: { pct: number; height?: number }) {
  const v = Math.min(100, Math.max(0, pct));
  return (
    <View
      className="w-full overflow-hidden bg-border"
      style={{ height, borderRadius: height / 2 }}
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: 100, now: Math.round(v) }}
    >
      <View className="h-full rounded-full bg-accent" style={{ width: `${v}%` }} />
    </View>
  );
}

type BadgeTone = 'accent' | 'good' | 'danger' | 'muted' | 'warn';

const BADGE_BG: Record<BadgeTone, string> = {
  accent: 'bg-accent-soft-strong',
  good: 'bg-good-soft',
  danger: 'bg-danger-soft',
  muted: 'bg-surface-2',
  warn: 'bg-surface-2',
};

const BADGE_TONE = { accent: 'link', good: 'good', danger: 'danger', muted: 'muted', warn: 'warn' } as const;

export function Badge({ label, tone = 'accent' }: { label: string; tone?: BadgeTone }) {
  return (
    <View className={`h-[22px] self-start justify-center rounded-pill px-2 ${BADGE_BG[tone]}`}>
      <Txt weight={700} tone={BADGE_TONE[tone]} numberOfLines={1} className="text-[12px] leading-4">{label}</Txt>
    </View>
  );
}

export function posterUri(path: string | null | undefined, size: 'w185' | 'w300' | 'w500' | 'w780' = 'w185') {
  if (!path) return null;
  return path.startsWith('https://') ? path : `https://image.tmdb.org/t/p/${size}${path}`;
}

export function Avatar({ name, size = 40, path }: { name: string; size?: number; path?: string | null }) {
  const t = useTheme();
  const uri = posterUri(path, 'w185');
  if (uri) {
    return (
      <Image
        source={{ uri }}
        style={{ width: size, height: size, borderRadius: size / 2 }}
        className="bg-surface-2"
        contentFit="cover"
        cachePolicy="memory-disk"
        accessibilityIgnoresInvertColors
      />
    );
  }
  const initials = name.includes('@') ? name[0]!.toUpperCase() : name.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('');
  return (
    <View
      className="items-center justify-center rounded-full bg-accent"
      style={{ width: size, height: size }}
      accessibilityElementsHidden
    >
      <Txt weight={800} tone="onAccent" style={{ fontSize: size * 0.4, color: t.onAccent }}>{initials}</Txt>
    </View>
  );
}
