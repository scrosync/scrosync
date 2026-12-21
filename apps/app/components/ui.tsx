import { createContext, useCallback, useContext, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import {
  ActivityIndicator, Modal, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View,
  type TextInputProps, type TextProps, type TextStyle, type ViewStyle,
} from 'react-native';
import { Image } from 'expo-image';
import { router, type Tabs } from 'expo-router';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop, SvgXml } from 'react-native-svg';
import { ART, type ArtName } from './art';
import { Icon, type IconName } from './Icon';
import { FONT, RADIUS, SPACE, TYPE, alpha, useTheme, type Theme, type Variant, type Weight } from './theme';

export { Icon, type IconName } from './Icon';
export { alpha, useTheme, type Theme } from './theme';

// ---------------------------------------------------------------- text

type Tone = 'text' | 'muted' | 'link' | 'onAccent' | 'danger' | 'good' | 'warn' | 'white';

export function Txt({ variant = 'body', tone = 'text', weight, center, style, children, ...rest }: TextProps & { variant?: Variant; tone?: Tone; weight?: Weight; center?: boolean }) {
  const t = useTheme();
  const { weight: w, ...type } = TYPE[variant];
  return (
    <Text {...rest} style={[type as TextStyle, { fontFamily: FONT[weight ?? w], color: tone === 'white' ? '#FFFFFF' : t[tone] }, center && { textAlign: 'center' }, style]}>
      {children}
    </Text>
  );
}

// ---------------------------------------------------------------- layout

export function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

export type Action = { icon: IconName; label: string; onPress: () => void };

function Actions({ actions }: { actions: Action[] }) {
  const t = useTheme();
  return (
    <View style={styles.actions}>
      {actions.map((a) => (
        <Pressable key={a.label} onPress={a.onPress} accessibilityRole="button" accessibilityLabel={a.label} hitSlop={8} style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
          <Icon name={a.icon} size={24} color={t.link} />
        </Pressable>
      ))}
    </View>
  );
}

/**
 * Every screen. Tab roots pass `title` (large title) or a custom `header`; pushed screens pass `back`
 * (the parent's name) and optionally `title`. `hero` renders edge to edge above the padded content.
 */
export function Screen({ children, title, back, actions = [], header, hero, scroll = true, onRefresh, refreshing = false }: {
  children: ReactNode; title?: string; back?: string; actions?: Action[]; header?: ReactNode; hero?: ReactNode;
  scroll?: boolean; onRefresh?: () => void; refreshing?: boolean;
}) {
  const t = useTheme();
  // Pull to refresh does not exist on web: offer the same action in the header.
  const acts = onRefresh && Platform.OS === 'web' ? [...actions, { icon: 'refresh-cw' as const, label: refreshing ? 'Syncing' : 'Sync', onPress: onRefresh }] : actions;
  const body = (
    <View style={styles.inner}>
      {!back && title ? (
        <View style={styles.largeHead}>
          <Txt variant="largeTitle" numberOfLines={1} style={{ flex: 1 }} accessibilityRole="header">{title}</Txt>
          <Actions actions={acts} />
        </View>
      ) : null}
      {back && title ? <Txt variant="title" accessibilityRole="header">{title}</Txt> : null}
      {header}
      {children}
    </View>
  );
  return (
    <SafeAreaView edges={hero ? ['left', 'right'] : ['top', 'left', 'right']} style={{ flex: 1, backgroundColor: t.bg }}>
      {back ? <BackBar label={back} actions={acts} /> : null}
      {scroll ? (
        <ScrollView
          contentContainerStyle={{ paddingBottom: back || hero ? 40 : 120 }}
          keyboardShouldPersistTaps="handled"
          refreshControl={onRefresh && Platform.OS !== 'web' ? <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={t.link} colors={[t.onAccent]} progressBackgroundColor={t.accent} /> : undefined}
        >
          {hero}
          {body}
        </ScrollView>
      ) : (
        <>
          {hero}
          {body}
        </>
      )}
    </SafeAreaView>
  );
}

function BackBar({ label, actions }: { label: string; actions: Action[] }) {
  const t = useTheme();
  return (
    <View style={styles.backBar}>
      <Pressable onPress={goBack} accessibilityRole="button" accessibilityLabel={`Back to ${label}`} hitSlop={8} style={({ pressed }) => [styles.backBtn, pressed && styles.pressed]}>
        <Icon name="chevron-left" size={28} color={t.link} />
        <Txt variant="body" tone="link" style={{ fontSize: 17 }}>{label}</Txt>
      </Pressable>
      <Actions actions={actions} />
    </View>
  );
}

export function Row({ children, style }: { children: ReactNode; style?: ViewStyle }) {
  return <View style={[styles.row, style]}>{children}</View>;
}

export function Section({ title, action, onAction }: { title: string; action?: string; onAction?: () => void }) {
  return (
    <View style={styles.section}>
      <Txt variant="section" accessibilityRole="header">{title}</Txt>
      {action && onAction ? (
        <Pressable onPress={onAction} accessibilityRole="button" hitSlop={8}>
          <Txt tone="link" weight={600}>{action}</Txt>
        </Pressable>
      ) : null}
    </View>
  );
}

type CardTone = 'surface' | 'surface2' | 'accent' | 'danger';

function cardBg(t: Theme, tone: CardTone) {
  return tone === 'accent' ? alpha(t.accent, 0.12) : tone === 'danger' ? alpha(t.danger, 0.14) : t[tone];
}

export function Card({ children, style, tone = 'surface', padded = true, onPress, accessibilityLabel }: {
  children: ReactNode; style?: ViewStyle; tone?: CardTone; padded?: boolean; onPress?: () => void; accessibilityLabel?: string;
}) {
  const t = useTheme();
  const base = [styles.card, padded && styles.cardPad, { backgroundColor: cardBg(t, tone) }, style];
  if (!onPress) return <View style={base}>{children}</View>;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={accessibilityLabel} style={({ pressed }) => [...base, pressed && styles.pressed]}>
      {children}
    </Pressable>
  );
}

export function Divider({ inset = 0 }: { inset?: number }) {
  const t = useTheme();
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: t.border, marginLeft: inset }} />;
}

type TileTone = 'accent' | 'good' | 'danger' | 'muted';

/** Settings/list row: optional icon tile, title, sub, right slot. Group rows in <Card padded={false}> with <Divider inset={58} />. */
export function ListRow({ title, sub, icon, tile = 'accent', right, onPress, destructive }: {
  title: string; sub?: string | null; icon?: IconName; tile?: TileTone; right?: 'chevron' | ReactNode; onPress?: () => void; destructive?: boolean;
}) {
  const t = useTheme();
  const tileBg = { accent: t.accent, good: t.good, danger: t.danger, muted: t.surface2 }[tile];
  const tileFg = { accent: t.onAccent, good: t.bg, danger: t.bg, muted: t.text }[tile];
  const content = (
    <>
      {icon ? (
        <View style={[styles.tile, { backgroundColor: tileBg }]}>
          <Icon name={icon} size={18} color={tileFg} strokeWidth={2.2} />
        </View>
      ) : null}
      <View style={{ flex: 1, gap: 2 }}>
        <Txt tone={destructive ? 'danger' : 'text'} numberOfLines={1} style={{ fontSize: 16 }}>{title}</Txt>
        {sub ? <Txt variant="sub" tone="muted" numberOfLines={2}>{sub}</Txt> : null}
      </View>
      {right === 'chevron' ? <Icon name="chevron-right" size={18} color={t.muted} /> : typeof right === 'string' ? <Txt tone="muted">{right}</Txt> : right}
    </>
  );
  const style = [styles.listRow, { minHeight: sub ? 62 : 50 }];
  if (!onPress) return <View style={style}>{content}</View>;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => [...style, pressed && { backgroundColor: alpha(t.text, 0.05) }]}>
      {content}
    </Pressable>
  );
}

// ---------------------------------------------------------------- controls

type ButtonKind = 'primary' | 'secondary' | 'ghost' | 'outline' | 'danger';

/** `plain` is the pre-overhaul name for `outline`. No label = round icon button. */
export function Button({ label, onPress, kind = 'primary', size, icon, disabled, busy, style, accessibilityLabel }: {
  label?: string; onPress: () => void; kind?: ButtonKind; size?: 'md' | 'sm'; icon?: IconName; disabled?: boolean; busy?: boolean; style?: ViewStyle; accessibilityLabel?: string;
}) {
  const t = useTheme();
  const h = size === 'sm' ? 36 : 52;
  const bg = { primary: t.accent, danger: t.danger, secondary: t.surface2, ghost: 'transparent', outline: 'transparent' }[kind];
  const fg = { primary: t.onAccent, danger: t.bg, secondary: t.text, ghost: t.link, outline: t.link }[kind];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: disabled || busy, busy }}
      onPress={onPress}
      disabled={disabled || busy}
      style={({ pressed }) => [
        styles.button,
        { height: h, minWidth: h, borderRadius: h / 2, paddingHorizontal: label ? (h > 40 ? 20 : 14) : 0, backgroundColor: bg },
        kind === 'outline' && { borderWidth: 1, borderColor: t.border },
        { opacity: disabled ? 0.45 : pressed ? 0.8 : 1 },
        style,
      ]}
    >
      {busy ? <ActivityIndicator color={fg} /> : icon ? <Icon name={icon} size={h > 40 ? 20 : 18} color={fg} /> : null}
      {label ? <Txt weight={700} style={{ color: fg, fontSize: h > 40 ? 16 : 14 }}>{label}</Txt> : null}
    </Pressable>
  );
}

export function Chip({ label, active, onPress }: { label: string; active?: boolean; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected: !!active }} onPress={onPress} style={({ pressed }) => [styles.chip, { backgroundColor: active ? t.accent : t.surface2 }, pressed && styles.pressed]}>
      <Txt weight={active ? 700 : 500} style={{ fontSize: 14, color: active ? t.onAccent : t.text }}>{label}</Txt>
    </Pressable>
  );
}

/** Horizontally scrolling row of chips, edge to edge. */
export function Chips({ children }: { children: ReactNode }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -SPACE.margin, flexGrow: 0 }} contentContainerStyle={{ paddingHorizontal: SPACE.margin, gap: 8 }}>
      {children}
    </ScrollView>
  );
}

export function Segmented({ items, value, onChange }: { items: string[]; value: number; onChange: (i: number) => void }) {
  const t = useTheme();
  return (
    <View style={[styles.segmented, { backgroundColor: t.surface2 }]} accessibilityRole="tablist">
      {items.map((it, i) => {
        const on = i === value;
        return (
          <Pressable key={it} onPress={() => onChange(i)} accessibilityRole="tab" accessibilityState={{ selected: on }} style={[styles.segment, on && { backgroundColor: t.mode === 'dark' ? alpha(t.text, 0.12) : t.surface }]}>
            <Txt weight={on ? 700 : 500} tone={on ? 'text' : 'muted'} numberOfLines={1} style={{ fontSize: 14 }}>{it}</Txt>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Labelled input. `hideLabel` keeps the label for screen readers only (search boxes); `right` is a trailing slot (clear button). */
export function Field({ label, icon, hideLabel, right, style, ...props }: TextInputProps & { label: string; icon?: IconName; hideLabel?: boolean; right?: ReactNode }) {
  const t = useTheme();
  return (
    <View style={{ gap: 6 }}>
      {hideLabel ? null : <Txt variant="sub" tone="muted" weight={600} style={{ marginLeft: 4 }}>{label}</Txt>}
      <View style={[styles.input, { backgroundColor: t.surface2, borderColor: t.border }]}>
        {icon ? <Icon name={icon} size={20} color={t.muted} /> : null}
        <TextInput placeholderTextColor={t.muted} accessibilityLabel={label} {...props} style={[{ flex: 1, alignSelf: 'stretch', color: t.text, fontFamily: FONT[500], fontSize: 16 }, style]} />
        {right}
      </View>
    </View>
  );
}

// ---------------------------------------------------------------- media

/** TMDB paths are relative; the server's keyless fallback (TVmaze) stores absolute URLs. */
export function posterUri(path: string | null | undefined, size: 'w185' | 'w300' | 'w500' | 'w780' = 'w185') {
  if (!path) return null;
  return path.startsWith('https://') ? path : `https://image.tmdb.org/t/p/${size}${path}`;
}

export function Poster({ path, size = 64, radius }: { path?: string | null; size?: number; radius?: number }) {
  const t = useTheme();
  const uri = posterUri(path, size > 160 ? 'w500' : 'w185');
  const style = { width: size, height: size * 1.5, borderRadius: radius ?? (size < 64 ? RADIUS.thumb : RADIUS.poster), backgroundColor: t.surface2, overflow: 'hidden' as const };
  if (uri) return <Image source={{ uri }} style={style} contentFit="cover" accessibilityIgnoresInvertColors />;
  return (
    <View style={[style, styles.center]}>
      <Icon name="film" size={Math.min(28, size / 2.5)} color={t.muted} />
    </View>
  );
}

/** 16:9 episode still, with the same fallback as Poster. */
export function Still({ path, width = 112 }: { path?: string | null; width?: number }) {
  const t = useTheme();
  const uri = posterUri(path, 'w300');
  const style = { width, height: (width * 9) / 16, borderRadius: RADIUS.thumb, backgroundColor: t.surface2, overflow: 'hidden' as const };
  if (uri) return <Image source={{ uri }} style={style} contentFit="cover" accessibilityIgnoresInvertColors />;
  return (
    <View style={[style, styles.center]}>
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
export function Artwork({ path, height = 230, onPress, accessibilityLabel, children }: { path?: string | null; height?: number; onPress?: () => void; accessibilityLabel?: string; children?: ReactNode }) {
  const t = useTheme();
  const uri = posterUri(path, 'w500');
  return (
    <Pressable onPress={onPress} disabled={!onPress} accessibilityRole={onPress ? 'button' : undefined} accessibilityLabel={accessibilityLabel} style={{ height, borderRadius: RADIUS.card, overflow: 'hidden', backgroundColor: t.surface2 }}>
      {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="cover" accessibilityIgnoresInvertColors /> : null}
      <Fade id="artwork-scrim" color="#000000" from={0.3} />
      <View style={[styles.heroBody, { left: 16, right: 16, bottom: 16 }]}>{children}</View>
    </Pressable>
  );
}

/** Full-bleed artwork fading into the background, with a back button. Children sit at the bottom. Use as <Screen hero>. */
export function PosterHero({ path, height = 440, children }: { path?: string | null; height?: number; children?: ReactNode }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const uri = posterUri(path, 'w780');
  return (
    <View style={{ height, backgroundColor: t.surface2 }}>
      {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="cover" accessibilityIgnoresInvertColors /> : null}
      <Fade id={`hero-fade-${t.mode}`} color={t.bg} from={0.4} />
      <Pressable onPress={goBack} accessibilityRole="button" accessibilityLabel="Back" style={[styles.heroBtn, { top: insets.top + 8 }]}>
        <Icon name="chevron-left" size={24} color="#FFFFFF" />
      </Pressable>
      <View style={styles.heroBody}>{children}</View>
    </View>
  );
}

export function Progress({ pct, height = 4 }: { pct: number; height?: number }) {
  const t = useTheme();
  const v = Math.min(100, Math.max(0, pct));
  return (
    <View style={{ height, borderRadius: height / 2, backgroundColor: t.border, overflow: 'hidden', width: '100%' }} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: Math.round(v) }}>
      <View style={{ width: `${v}%`, height: '100%', backgroundColor: t.accent, borderRadius: height / 2 }} />
    </View>
  );
}

type BadgeTone = 'accent' | 'good' | 'danger' | 'muted';

export function Badge({ label, tone = 'accent' }: { label: string; tone?: BadgeTone }) {
  const t = useTheme();
  const c = { accent: t.accent, good: t.good, danger: t.danger, muted: t.muted }[tone];
  const fg = { accent: t.link, good: t.good, danger: t.danger, muted: t.muted }[tone];
  return (
    <View style={[styles.badge, { backgroundColor: alpha(c, 0.16) }]}>
      <Txt weight={700} style={{ fontSize: 12, color: fg }} numberOfLines={1}>{label}</Txt>
    </View>
  );
}

export function Avatar({ name, size = 40, path }: { name: string; size?: number; path?: string | null }) {
  const t = useTheme();
  const uri = posterUri(path, 'w185');
  if (uri) return <Image source={{ uri }} style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: t.surface2 }} contentFit="cover" accessibilityIgnoresInvertColors />;
  const initials = name.includes('@') ? name[0]!.toUpperCase() : name.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('');
  return (
    <View style={[styles.center, { width: size, height: size, borderRadius: size / 2, backgroundColor: t.accent }]} accessibilityElementsHidden>
      <Txt weight={800} style={{ fontSize: size * 0.4, color: t.onAccent }}>{initials}</Txt>
    </View>
  );
}

// ---------------------------------------------------------------- feedback

/** Home's problem banner: shown only when the user must act. */
export function Banner({ title, sub, action, onPress, icon = 'triangle-alert', tone = 'danger' }: {
  title: string; sub?: string; action?: string; onPress?: () => void; icon?: IconName; tone?: 'danger' | 'accent';
}) {
  const t = useTheme();
  const c = tone === 'danger' ? t.danger : t.link;
  return (
    <Card tone={tone} onPress={onPress} style={styles.banner}>
      <Icon name={icon} size={24} color={c} />
      <View style={{ flex: 1, gap: 2 }}>
        <Txt variant="headline" style={{ fontSize: 15 }}>{title}</Txt>
        {sub ? <Txt variant="sub" tone="muted">{sub}</Txt> : null}
      </View>
      {action ? <Txt weight={700} style={{ color: c }}>{action}</Txt> : null}
    </Card>
  );
}

/** One of the approved I2 illustrations (components/art.ts, generated by design/figcraft/export_art.py), themed and decorative. */
export function Illustration({ name, width }: { name: ArtName; width?: number }) {
  const t = useTheme();
  const a = ART[name];
  return (
    <View style={{ width: width ?? a.width, maxWidth: '100%', aspectRatio: a.width / a.height, alignSelf: 'center' }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <SvgXml xml={a[t.mode]} width="100%" height="100%" />
    </View>
  );
}

export function Empty({ art, icon, title, children, actions }: { art?: ArtName; icon?: IconName; title?: string; children?: ReactNode; actions?: ReactNode }) {
  const t = useTheme();
  return (
    <View style={styles.empty}>
      {art ? <Illustration name={art} /> : icon ? <Icon name={icon} size={44} color={t.link} strokeWidth={1.75} /> : null}
      {title ? <Txt variant="section" center>{title}</Txt> : null}
      {children ? <Txt tone="muted" center>{children}</Txt> : null}
      {actions ? <View style={{ alignSelf: 'stretch', gap: 8, marginTop: 8 }}>{actions}</View> : null}
    </View>
  );
}

export function Loading() {
  const t = useTheme();
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <ActivityIndicator color={t.link} style={{ marginTop: 96 }} />
    </View>
  );
}

// ---------------------------------------------------------------- tab bar

type TabBarProps = Parameters<NonNullable<ComponentProps<typeof Tabs>['tabBar']>>[0];
const TAB_ICON: Record<string, IconName> = { index: 'house', search: 'search', library: 'library', you: 'circle-user' };

/** Floating pill tab bar (icons + labels). Screens reserve 120 px at the bottom for it. */
export function TabBar({ state, descriptors, emitter, navigateToTab }: TabBarProps) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View pointerEvents="box-none" style={[styles.tabWrap, { bottom: Math.max(insets.bottom, 12) }]}>
      <View style={[styles.tabBar, { backgroundColor: t.surface, borderColor: alpha(t.text, 0.1) }]} accessibilityRole="tablist">
        {state.routes.map((route, i) => {
          const focused = state.index === i;
          const c = focused ? t.link : t.muted;
          const label = descriptors[route.key]?.options.title ?? route.name;
          const onPress = () => {
            const e = emitter.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
            if (!focused && !e.defaultPrevented) navigateToTab(route.key);
          };
          return (
            <Pressable key={route.key} onPress={onPress} accessibilityRole="tab" accessibilityState={{ selected: focused }} accessibilityLabel={label} style={styles.tab}>
              <Icon name={TAB_ICON[route.name] ?? 'circle'} size={24} color={c} strokeWidth={focused ? 2.4 : 2} />
              <Txt variant="tab" weight={focused ? 700 : 600} style={{ color: c }}>{label}</Txt>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

// ---------------------------------------------------------------- sheet & toast

/** Bottom sheet: full-screen dimmed backdrop, rounded panel pinned to the bottom. Mount only while open. */
export function Sheet({ visible, onClose, children }: { visible: boolean; onClose: () => void; children: ReactNode }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.sheetFill}>
        <Pressable onPress={onClose} accessibilityLabel="Close" style={[StyleSheet.absoluteFill, { backgroundColor: '#00000080' }]} />
        <View style={[styles.sheetPanel, { backgroundColor: t.surface, paddingBottom: insets.bottom + 20, maxHeight: '92%' }]}>
          <View style={[styles.sheetGrabber, { backgroundColor: t.border }]} />
          <ScrollView bounces={false} showsVerticalScrollIndicator={false} contentContainerStyle={{ gap: 12 }}>
            {children}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

type ToastMsg = { message: string; action?: { label: string; onPress: () => void } };

const ToastCtx = createContext<(msg: ToastMsg) => void>(() => undefined);

/** One toast at a time, 4 s, optional action. Mount once, above the screens. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [toast, setToast] = useState<ToastMsg | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hide = useCallback(() => {
    clearTimeout(timer.current);
    setToast(null);
  }, []);
  const show = useCallback((msg: ToastMsg) => {
    clearTimeout(timer.current);
    setToast(msg);
    timer.current = setTimeout(() => setToast(null), 4000);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      {toast ? (
        <View pointerEvents="box-none" accessibilityLiveRegion="polite" style={[styles.toastWrap, { bottom: insets.bottom + 96 }]}>
          <View style={[styles.toast, { backgroundColor: t.text }]}>
            <Txt style={{ color: t.bg, flex: 1 }}>{toast.message}</Txt>
            {toast.action ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={toast.action.label}
                hitSlop={8}
                onPress={() => {
                  toast.action?.onPress();
                  hide();
                }}
              >
                <Txt weight={800} style={{ color: t.accent }}>{toast.action.label}</Txt>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}
    </ToastCtx.Provider>
  );
}

export function useToast(): (msg: ToastMsg) => void {
  return useContext(ToastCtx);
}

const styles = StyleSheet.create({
  inner: { paddingHorizontal: SPACE.margin, paddingTop: 8, gap: SPACE.gap, width: '100%', maxWidth: 900, alignSelf: 'center' },
  largeHead: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 8 },
  backBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 8, height: 48, width: '100%', maxWidth: 916, alignSelf: 'center' },
  backBtn: { flexDirection: 'row', alignItems: 'center', minHeight: 44 },
  actions: { flexDirection: 'row', gap: 4 },
  action: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.7 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  section: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', marginTop: SPACE.section - SPACE.gap },
  card: { borderRadius: RADIUS.card, overflow: 'hidden' },
  cardPad: { padding: 16, gap: 10 },
  listRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 8 },
  tile: { width: 30, height: 30, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  chip: { height: 32, paddingHorizontal: 14, borderRadius: RADIUS.pill, justifyContent: 'center' },
  segmented: { flexDirection: 'row', height: 36, borderRadius: RADIUS.pill, padding: 3 },
  segment: { flex: 1, borderRadius: RADIUS.pill, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  input: { flexDirection: 'row', alignItems: 'center', gap: 10, height: 48, borderRadius: 16, borderWidth: 1, paddingHorizontal: 14 },
  center: { alignItems: 'center', justifyContent: 'center' },
  heroBtn: { position: 'absolute', left: 16, width: 40, height: 40, borderRadius: 20, backgroundColor: '#00000066', alignItems: 'center', justifyContent: 'center' },
  heroBody: { position: 'absolute', left: SPACE.margin, right: SPACE.margin, bottom: 12, gap: 6 },
  badge: { height: 22, paddingHorizontal: 8, borderRadius: RADIUS.pill, justifyContent: 'center', alignSelf: 'flex-start' },
  banner: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  empty: { alignItems: 'center', gap: 8, paddingVertical: 32, paddingHorizontal: 16 },
  tabWrap: { position: 'absolute', left: 18, right: 18, alignItems: 'center' },
  tabBar: { flexDirection: 'row', height: 66, width: '100%', maxWidth: 520, borderRadius: 33, borderWidth: 1, boxShadow: '0 10px 30px rgba(0, 0, 0, 0.19)' },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 3 },
  sheetFill: { flex: 1, justifyContent: 'flex-end' },
  sheetPanel: { borderTopLeftRadius: RADIUS.sheet, borderTopRightRadius: RADIUS.sheet, padding: 20, gap: 12, maxWidth: 560, width: '100%', alignSelf: 'center' },
  sheetGrabber: { width: 36, height: 5, borderRadius: 3, alignSelf: 'center' },
  toastWrap: { position: 'absolute', left: 16, right: 16 },
  toast: { borderRadius: 16, paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', alignItems: 'center', gap: 12 },
});
