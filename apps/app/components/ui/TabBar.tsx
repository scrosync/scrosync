import type { ComponentProps } from 'react';
import { Pressable, View } from 'react-native';
import type { Tabs } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon, type IconName } from './Icon';
import { Txt } from './Text';
import { useTheme } from './theme';

type TabBarProps = Parameters<NonNullable<ComponentProps<typeof Tabs>['tabBar']>>[0];
const TAB_ICON: Record<string, IconName> = { index: 'house', search: 'search', library: 'library', you: 'circle-user' };

/** Floating pill tab bar (icons + labels). Screens reserve 120 px at the bottom for it. */
export function TabBar({ state, descriptors, emitter, navigateToTab }: TabBarProps) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View
      pointerEvents="box-none"
      className="absolute left-[18px] right-[18px] items-center"
      style={{ bottom: Math.max(insets.bottom, 12) }}
    >
      <View
        className="h-[66px] w-full max-w-[520px] flex-row rounded-full border border-border-strong bg-surface shadow-lg shadow-black/20"
        accessibilityRole="tablist"
      >
        {state.routes.map((route, i) => {
          const focused = state.index === i;
          const c = focused ? t.link : t.muted;
          const label = descriptors[route.key]?.options.title ?? route.name;
          const onPress = () => {
            const e = emitter.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
            if (!focused && !e.defaultPrevented) navigateToTab(route.key);
          };
          return (
            <Pressable
              key={route.key}
              onPress={onPress}
              accessibilityRole="tab"
              accessibilityState={{ selected: focused }}
              accessibilityLabel={label}
              className="flex-1 items-center justify-center gap-[3px] active:opacity-80"
            >
              <Icon name={TAB_ICON[route.name] ?? 'circle'} size={24} color={c} strokeWidth={focused ? 2.4 : 2} />
              <Txt variant="tab" weight={focused ? 700 : 600} tone={focused ? 'link' : 'muted'}>{label}</Txt>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
