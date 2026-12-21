import type { ReactNode } from 'react';
import { Image } from 'expo-image';
import { Pressable, StyleSheet, View } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { cn } from '@/lib/cn';
import { Icon } from './Icon';
import { posterUri } from './Surfaces';
import { useTheme } from './theme';
import { goBack } from './Screen';

export { posterUri } from './Surfaces';

export function Poster({ path, size = 64, radius }: { path?: string | null; size?: number; radius?: number }) {
  const t = useTheme();
  const uri = posterUri(path, size > 160 ? 'w500' : 'w185');
  const style = {
    width: size,
    height: size * 1.5,
    borderRadius: radius ?? (size < 64 ? 10 : 16),
    backgroundColor: t.surface2,
    overflow: 'hidden' as const,
  };
  if (uri) return <Image source={{ uri }} style={style} contentFit="cover" cachePolicy="memory-disk" accessibilityIgnoresInvertColors />;
  return (
    <View style={style} className="items-center justify-center">
      <Icon name="film" size={Math.min(28, size / 2.5)} color={t.muted} />
    </View>
  );
}

/** 16:9 episode still, with the same fallback as Poster. */
export function Still({ path, width = 112 }: { path?: string | null; width?: number }) {
  const t = useTheme();
  const uri = posterUri(path, 'w300');
  const style = {
    width,
    height: (width * 9) / 16,
    borderRadius: 10,
    backgroundColor: t.surface2,
    overflow: 'hidden' as const,
  };
  if (uri) return <Image source={{ uri }} style={style} contentFit="cover" cachePolicy="memory-disk" accessibilityIgnoresInvertColors />;
  return (
    <View style={style} className="items-center justify-center">
      <Icon name="tv" size={20} color={t.muted} />
    </View>
  );
}

function Fade({ id, color, from }: { id: string; color: string; from: number }) {
  return (
    <Svg width="100%" height="100%" style={StyleSheet.absoluteFill} pointerEvents="none">
      <Defs>
        <LinearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <Stop offset={from} stopColor={color} stopOpacity={0} />
          <Stop offset={1} stopColor={color} stopOpacity={1} />
        </LinearGradient>
      </Defs>
      <Rect width="100%" height="100%" fill={`url(#${id})`} />
    </Svg>
  );
}

/** Artwork card (cover-cropped poster) with a dark bottom scrim; children sit at the bottom in white. Home's Continue hero. */
export function Artwork({ path, height = 230, onPress, accessibilityLabel, children, overlay, className }: {
  path?: string | null; height?: number; onPress?: () => void; accessibilityLabel?: string; children?: ReactNode;
  overlay?: ReactNode; className?: string;
}) {
  const uri = posterUri(path, 'w500');
  return (
    <View style={{ height }} className={cn('relative', className)}>
      <Pressable
        onPress={onPress}
        disabled={!onPress}
        accessibilityRole={onPress ? 'button' : undefined}
        accessibilityLabel={accessibilityLabel}
        className="h-full overflow-hidden rounded-card bg-surface-2 active:opacity-90"
      >
        {uri ? <Image source={{ uri }} className="absolute inset-0 h-full w-full" contentFit="cover" cachePolicy="memory-disk" accessibilityIgnoresInvertColors /> : null}
        <Fade id="artwork-scrim" color="#000000" from={0.3} />
        <View className="absolute bottom-4 left-4 right-4 gap-1.5">{children}</View>
      </Pressable>
      {overlay ? (
        <View pointerEvents="box-none" className="absolute bottom-4 left-4 right-4 flex-row items-end justify-end gap-2">
          {overlay}
        </View>
      ) : null}
    </View>
  );
}

/** Full-bleed artwork fading into the background, with back and optional share buttons. Children sit at the bottom. Use as <Screen hero>. */
export function PosterHero({ path, height = 440, onShare, children }: {
  path?: string | null; height?: number; onShare?: () => void; children?: ReactNode;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const uri = posterUri(path, 'w780');
  return (
    <View style={{ height, backgroundColor: t.surface2 }}>
      {uri ? <Image source={{ uri }} className="absolute inset-0 h-full w-full" contentFit="cover" cachePolicy="memory-disk" accessibilityIgnoresInvertColors /> : null}
      <Fade id={`hero-fade-${t.mode}`} color={t.bg} from={0.4} />
      <Pressable
        onPress={goBack}
        accessibilityRole="button"
        accessibilityLabel="Back"
        className="absolute left-4 h-10 w-10 items-center justify-center rounded-full bg-[#00000066] active:opacity-80"
        style={{ top: insets.top + 8 }}
      >
        <Icon name="chevron-left" size={24} color="#FFFFFF" />
      </Pressable>
      {onShare ? (
        <Pressable
          onPress={onShare}
          accessibilityRole="button"
          accessibilityLabel="Share"
          className="absolute right-4 h-10 w-10 items-center justify-center rounded-full bg-[#00000066] active:opacity-80"
          style={{ top: insets.top + 8 }}
        >
          <Icon name="share" size={22} color="#FFFFFF" />
        </Pressable>
      ) : null}
      <View className="absolute bottom-3 left-5 right-5 gap-1.5">{children}</View>
    </View>
  );
}
