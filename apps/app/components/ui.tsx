import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useColorScheme, type TextInputProps, type ViewStyle } from 'react-native';
import { Image } from 'expo-image';
import { SafeAreaView } from 'react-native-safe-area-context';

const palette = {
  light: { bg: '#f6f7f9', card: '#ffffff', text: '#14161a', muted: '#5d6470', border: '#e2e5ea', accent: '#2f6fed', danger: '#c62828', good: '#2e7d32' },
  dark: { bg: '#0f1115', card: '#181b21', text: '#eef0f3', muted: '#9aa2ae', border: '#2a2f38', accent: '#6c9bff', danger: '#ef6b6b', good: '#6fcf7a' },
};

export function useTheme() {
  return palette[useColorScheme() === 'dark' ? 'dark' : 'light'];
}

export function Screen({ children, scroll = true, onRefresh, refreshing }: { children: ReactNode; scroll?: boolean; onRefresh?: () => void; refreshing?: boolean }) {
  const t = useTheme();
  const body = <View style={styles.inner}>{children}</View>;
  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={{ flex: 1, backgroundColor: t.bg }}>
      {scroll ? (
        <ScrollView contentContainerStyle={{ paddingBottom: 32 }} keyboardShouldPersistTaps="handled">
          {onRefresh ? (
            <View style={styles.refreshRow}>
              <Button small label={refreshing ? 'Syncing…' : 'Sync'} onPress={onRefresh} disabled={refreshing} />
            </View>
          ) : null}
          {body}
        </ScrollView>
      ) : (
        body
      )}
    </SafeAreaView>
  );
}

export function H1({ children }: { children: ReactNode }) {
  return <Text style={[styles.h1, { color: useTheme().text }]}>{children}</Text>;
}

export function H2({ children }: { children: ReactNode }) {
  return <Text style={[styles.h2, { color: useTheme().text }]}>{children}</Text>;
}

export function T({ children, muted, style, numberOfLines, selectable }: { children: ReactNode; muted?: boolean; style?: object; numberOfLines?: number; selectable?: boolean }) {
  const t = useTheme();
  return (
    <Text selectable={selectable} numberOfLines={numberOfLines} style={[{ color: muted ? t.muted : t.text, fontSize: 15 }, style]}>
      {children}
    </Text>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  const t = useTheme();
  return <View style={[styles.card, { backgroundColor: t.card, borderColor: t.border }, style]}>{children}</View>;
}

export function Row({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  return <View style={[styles.row, style]}>{children}</View>;
}

export function Button({ label, onPress, kind = 'primary', small, disabled }: { label: string; onPress: () => void; kind?: 'primary' | 'plain' | 'danger'; small?: boolean; disabled?: boolean }) {
  const t = useTheme();
  const bg = kind === 'primary' ? t.accent : kind === 'danger' ? t.danger : 'transparent';
  const fg = kind === 'plain' ? t.accent : '#fff';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [styles.button, small && styles.small, { backgroundColor: bg, borderColor: kind === 'plain' ? t.border : bg, opacity: disabled ? 0.5 : pressed ? 0.8 : 1 }]}
    >
      <Text style={{ color: fg, fontWeight: '600', fontSize: small ? 13 : 15 }}>{label}</Text>
    </Pressable>
  );
}

export function Chip({ label, active, onPress }: { label: string; active?: boolean; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected: active }} onPress={onPress} style={[styles.chip, { borderColor: active ? t.accent : t.border, backgroundColor: active ? t.accent : 'transparent' }]}>
      <Text style={{ color: active ? '#fff' : t.text, fontSize: 13 }}>{label}</Text>
    </Pressable>
  );
}

export function Field(props: TextInputProps & { label: string }) {
  const t = useTheme();
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: t.muted, fontSize: 13 }}>{props.label}</Text>
      <TextInput placeholderTextColor={t.muted} {...props} style={[styles.input, { color: t.text, borderColor: t.border, backgroundColor: t.card }, props.style]} />
    </View>
  );
}

export function Poster({ path, size = 64 }: { path?: string | null; size?: number }) {
  const t = useTheme();
  const style = { width: size, height: size * 1.5, borderRadius: 6, backgroundColor: t.border };
  // TMDB paths are relative; the server's keyless fallback (TVmaze) stores absolute URLs.
  const uri = path?.startsWith('https://') ? path : `https://image.tmdb.org/t/p/w185${path}`;
  return path ? <Image source={{ uri }} style={style} contentFit="cover" accessibilityIgnoresInvertColors /> : <View style={style} />;
}

export function Bar({ pct }: { pct: number }) {
  const t = useTheme();
  return (
    <View style={[styles.bar, { backgroundColor: t.border }]} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: Math.round(pct) }}>
      <View style={{ width: `${Math.min(100, Math.max(0, pct))}%`, height: '100%', backgroundColor: t.accent, borderRadius: 3 }} />
    </View>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <T muted style={{ textAlign: 'center', paddingVertical: 24 }}>{children}</T>;
}

export function Loading() {
  return <ActivityIndicator style={{ marginTop: 32 }} />;
}

const styles = StyleSheet.create({
  inner: { padding: 16, gap: 12, width: '100%', maxWidth: 900, alignSelf: 'center' },
  refreshRow: { flexDirection: 'row', justifyContent: 'flex-end', paddingHorizontal: 16, paddingTop: 8 },
  h1: { fontSize: 28, fontWeight: '700' },
  h2: { fontSize: 19, fontWeight: '700', marginTop: 8 },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, padding: 12, gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  button: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 8, borderWidth: 1, alignItems: 'center', minHeight: 44, justifyContent: 'center' },
  small: { paddingHorizontal: 10, paddingVertical: 6, minHeight: 36 },
  chip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16, borderWidth: 1, minHeight: 32, justifyContent: 'center' },
  input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, minHeight: 44 },
  bar: { height: 6, borderRadius: 3, overflow: 'hidden', width: '100%' },
});
