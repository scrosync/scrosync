import type { ReactNode } from 'react';
import { Platform, Pressable, RefreshControl, ScrollView, View, type StyleProp, type ViewStyle } from 'react-native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { cn } from '@/lib/cn';
import { Icon, type IconName } from './Icon';
import { Txt } from './Text';
import { useTheme } from './theme';

export function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

export type Action = { icon: IconName; label: string; onPress: () => void };

function Actions({ actions }: { actions: Action[] }) {
  const t = useTheme();
  return (
    <View className="flex-row gap-1">
      {actions.map((a) => (
        <Pressable
          key={a.label}
          onPress={a.onPress}
          accessibilityRole="button"
          accessibilityLabel={a.label}
          hitSlop={8}
          className="h-11 w-11 items-center justify-center active:opacity-70"
        >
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
    <View className={cn('w-full max-w-[900px] self-center gap-4 px-5 pt-2', !scroll && 'flex-1')}>
      {!back && title ? (
        <View className="flex-row items-center gap-2 pt-2">
          <Txt variant="largeTitle" numberOfLines={1} className="flex-1" accessibilityRole="header">{title}</Txt>
          <Actions actions={acts} />
        </View>
      ) : null}
      {back && title ? <Txt variant="title" accessibilityRole="header">{title}</Txt> : null}
      {header}
      {children}
    </View>
  );
  return (
    <SafeAreaView edges={hero ? ['left', 'right'] : ['top', 'left', 'right']} className="flex-1 bg-bg">
      {back ? <BackBar label={back} actions={acts} /> : null}
      {scroll ? (
        <ScrollView
          contentContainerClassName={back || hero ? 'pb-10' : 'pb-[120px]'}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            onRefresh && Platform.OS !== 'web' ? (
              <RefreshControl
                refreshing={refreshing}
                onRefresh={onRefresh}
                tintColor={t.link}
                colors={[t.accent]}
                progressBackgroundColor={t.accent}
              />
            ) : undefined
          }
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
    <View className="h-12 w-full max-w-[916px] flex-row items-center justify-between self-center px-2">
      <Pressable onPress={goBack} accessibilityRole="button" accessibilityLabel={`Back to ${label}`} hitSlop={8} className="min-h-11 flex-row items-center active:opacity-70">
        <Icon name="chevron-left" size={28} color={t.link} />
        <Txt variant="body" tone="link" className="text-[17px]">{label}</Txt>
      </Pressable>
      <Actions actions={actions} />
    </View>
  );
}

export function Row({ children, className, style }: { children: ReactNode; className?: string; style?: StyleProp<ViewStyle> }) {
  return <View style={style} className={cn('flex-row flex-wrap items-center gap-2.5', className)}>{children}</View>;
}

export function Section({ title, action, onAction }: { title: string; action?: string; onAction?: () => void }) {
  return (
    <View className="mt-2 flex-row items-baseline justify-between">
      <Txt variant="section" accessibilityRole="header">{title}</Txt>
      {action && onAction ? (
        <Pressable onPress={onAction} accessibilityRole="button" hitSlop={8} className="active:opacity-70">
          <Txt tone="link" weight={600}>{action}</Txt>
        </Pressable>
      ) : null}
    </View>
  );
}
