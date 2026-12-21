import '../global.css';
import { useEffect } from 'react';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { Manrope_400Regular, Manrope_500Medium, Manrope_600SemiBold, Manrope_700Bold, Manrope_800ExtraBold, useFonts } from '@expo-google-fonts/manrope';
import { Uniwind } from 'uniwind';
import { ServicesProvider, useLive } from '@/storage/ServicesProvider';
import { SvodHost } from '@/bridge/SvodHost';
import { HostedTmdbGate } from '@/components/HostedTmdbGate';
import { ToastProvider, useTheme } from '@/components/ui';

void SplashScreen.preventAutoHideAsync();

/** Applies the optional Appearance override from Settings (System follows the device). */
function ThemeSync() {
  const preference = useLive((s) => s.store.getMeta('themePreference'));
  useEffect(() => {
    Uniwind.setTheme(preference === 'light' || preference === 'dark' ? preference : 'system');
  }, [preference]);
  return null;
}

export default function RootLayout() {
  const t = useTheme();
  const [loaded, error] = useFonts({ Manrope_400Regular, Manrope_500Medium, Manrope_600SemiBold, Manrope_700Bold, Manrope_800ExtraBold });
  useEffect(() => {
    if (loaded || error) void SplashScreen.hideAsync();
  }, [loaded, error]);
  // A font load failure falls back to the system font rather than blocking the app.
  if (!loaded && !error) return null;

  const base = t.mode === 'dark' ? DarkTheme : DefaultTheme;
  const nav = { ...base, colors: { ...base.colors, background: t.bg, card: t.surface, text: t.text, border: t.border, primary: t.accent } };
  return (
    <ThemeProvider value={nav}>
      <ServicesProvider>
        <ThemeSync />
        <ToastProvider>
          <HostedTmdbGate>
            {/* Every screen draws its own header (components/ui Screen). */}
            <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.bg } }} />
            <StatusBar style={t.mode === 'dark' ? 'light' : 'dark'} />
            <SvodHost />
          </HostedTmdbGate>
        </ToastProvider>
      </ServicesProvider>
    </ThemeProvider>
  );
}
