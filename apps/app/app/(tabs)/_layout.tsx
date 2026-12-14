import { Redirect, Tabs } from 'expo-router';
import { TabBar } from '@/components/ui';
import { useServices } from '@/storage/ServicesProvider';
import { useAutoSvodSync } from '@/svod/auto';

export default function TabsLayout() {
  useAutoSvodSync();
  const { signedIn } = useServices();
  if (!signedIn) return <Redirect href="/login" />;
  return (
    <Tabs screenOptions={{ headerShown: false }} tabBar={(props) => <TabBar {...props} />}>
      <Tabs.Screen name="index" options={{ title: 'Home' }} />
      <Tabs.Screen name="search" options={{ title: 'Search' }} />
      <Tabs.Screen name="library" options={{ title: 'Library' }} />
      <Tabs.Screen name="you" options={{ title: 'You' }} />
    </Tabs>
  );
}
