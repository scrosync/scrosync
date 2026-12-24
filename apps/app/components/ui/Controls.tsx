import type { ReactNode } from 'react';
import {
  ActivityIndicator, Pressable, ScrollView, TextInput, View,
  type StyleProp, type TextInputProps, type ViewStyle,
} from 'react-native';
import { cn } from '@/lib/cn';
import { Icon, type IconName } from './Icon';
import { Txt } from './Text';
import { useTheme } from './theme';

type ButtonKind = 'primary' | 'secondary' | 'ghost' | 'outline' | 'danger';

const BUTTON_BG: Record<ButtonKind, string> = {
  primary: 'bg-accent',
  danger: 'bg-danger',
  secondary: 'bg-surface-2',
  ghost: 'bg-transparent',
  outline: 'bg-transparent border border-border',
};

const BUTTON_TONE = {
  primary: 'onAccent',
  danger: 'onDanger',
  secondary: 'text',
  ghost: 'link',
  outline: 'link',
} as const;

/** `plain` is the pre-overhaul name for `outline`. No label = round icon button. */
export function Button({ label, onPress, kind = 'primary', size, icon, disabled, busy, className, style, accessibilityLabel, testID }: {
  label?: string; onPress: () => void; kind?: ButtonKind; size?: 'md' | 'sm'; icon?: IconName; disabled?: boolean; busy?: boolean;
  className?: string; style?: StyleProp<ViewStyle>; accessibilityLabel?: string; testID?: string;
}) {
  const t = useTheme();
  const fg = { primary: t.onAccent, danger: t.onDanger, secondary: t.text, ghost: t.link, outline: t.link }[kind];
  const sizeClass = size === 'sm' ? (label ? 'h-9 min-w-9 px-3.5' : 'h-9 w-9') : (label ? 'h-[52px] min-w-[52px] px-5' : 'h-[52px] w-[52px]');
  const classes = cn(
    'flex-row items-center justify-center gap-1.5 rounded-pill active:opacity-80',
    sizeClass,
    BUTTON_BG[kind],
    disabled && 'opacity-45',
    className,
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      testID={testID}
      accessibilityState={{ disabled: disabled || busy, busy }}
      onPress={onPress}
      disabled={disabled || busy}
      style={style}
      className={classes}
    >
      {busy ? <ActivityIndicator color={fg} /> : icon ? <Icon name={icon} size={size === 'sm' ? 18 : 20} color={fg} /> : null}
      {label ? <Txt tone={BUTTON_TONE[kind]} weight={700} className={size === 'sm' ? 'text-[14px]' : 'text-[16px]'}>{label}</Txt> : null}
    </Pressable>
  );
}

export function Chip({ label, active, onPress, accessibilityLabel }: { label: string; active?: boolean; onPress: () => void; accessibilityLabel?: string }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected: !!active }}
      onPress={onPress}
      className={cn('h-8 justify-center rounded-pill px-3.5 active:opacity-80', active ? 'bg-accent' : 'bg-surface-2')}
    >
      <Txt weight={active ? 700 : 500} tone={active ? 'onAccent' : 'text'} className="text-[14px]">{label}</Txt>
    </Pressable>
  );
}

/** Horizontally scrolling row of chips, edge to edge. */
export function Chips({ children }: { children: ReactNode }) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      className="-mx-5 grow-0"
      contentContainerClassName="gap-2 px-5"
    >
      {children}
    </ScrollView>
  );
}

export function Segmented({ items, value, onChange }: { items: string[]; value: number; onChange: (i: number) => void }) {
  return (
    <View className="h-9 flex-row rounded-pill bg-surface-2 p-[3px]" accessibilityRole="tablist">
      {items.map((it, i) => {
        const on = i === value;
        return (
          <Pressable
            key={it}
            testID={`segment-${it}`}
            onPress={() => onChange(i)}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            className={cn('flex-1 items-center justify-center rounded-pill px-1 active:opacity-80', on && 'bg-segment-active')}
          >
            <Txt weight={on ? 700 : 500} tone={on ? 'text' : 'muted'} numberOfLines={1} className="text-[14px]">{it}</Txt>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Labelled input. `hideLabel` keeps the label for screen readers only (search boxes); `right` is a trailing slot (clear button). */
export function Field({ label, icon, hideLabel, right, className, multiline, ...props }: TextInputProps & {
  label: string; icon?: IconName; hideLabel?: boolean; right?: ReactNode;
}) {
  const t = useTheme();
  return (
    <View className="gap-1.5">
      {hideLabel ? null : <Txt variant="sub" tone="muted" weight={600} className="ml-1">{label}</Txt>}
      <View
        className={
          multiline
            ? 'min-h-20 flex-row items-start gap-2.5 rounded-2xl border border-border bg-surface-2 px-3.5 py-3'
            : 'h-12 flex-row items-center gap-2.5 rounded-2xl border border-border bg-surface-2 px-3.5'
        }
      >
        {icon ? <Icon name={icon} size={20} color={t.muted} /> : null}
        <TextInput
          placeholderTextColor={t.muted}
          accessibilityLabel={label}
          multiline={multiline}
          {...props}
          className={cn('flex-1 self-stretch font-manrope-medium text-[16px] text-text', className)}
        />
        {right}
      </View>
    </View>
  );
}
