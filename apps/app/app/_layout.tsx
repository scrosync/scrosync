import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { useColorScheme } from 'react-native';
import { ServicesProvider } from '@/storage/ServicesProvider';
import { SvodHost } from '@/bridge/SvodHost';

export default function RootLayout() {
  const dark = useColorScheme() === 'dark';
  return (
    <ThemeProvider value={dark ? DarkTheme : DefaultTheme}>
      <ServicesProvider>
        <Stack screenOptions={{ headerBackTitle: 'Back' }}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="login" options={{ headerShown: false }} />
          <Stack.Screen name="item/[key]" options={{ title: '' }} />
          <Stack.Screen name="list/[id]" options={{ title: 'List' }} />
          <Stack.Screen name="search" options={{ title: 'Search' }} />
          <Stack.Screen name="settings" options={{ title: 'Settings' }} />
          <Stack.Screen name="diagnostics" options={{ title: 'Diagnostics' }} />
          <Stack.Screen name="integrations" options={{ title: 'Integrations' }} />
          <Stack.Screen name="providers" options={{ title: 'Streaming services' }} />
          <Stack.Screen name="review" options={{ title: 'Match review' }} />
          <Stack.Screen name="import" options={{ title: 'Import and export' }} />
        </Stack>
        <SvodHost />
      </ServicesProvider>
    </ThemeProvider>
  );
}
