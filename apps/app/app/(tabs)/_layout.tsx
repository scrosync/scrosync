import { Redirect, Tabs } from 'expo-router';
import { useServices } from '@/storage/ServicesProvider';

export default function TabsLayout() {
  const { signedIn } = useServices();
  if (!signedIn) return <Redirect href="/login" />;
  const tab = (title: string) => ({ title, tabBarIcon: () => null, tabBarIconStyle: { display: 'none' as const }, tabBarLabelStyle: { fontSize: 13 } });
  return (
    <Tabs screenOptions={{ headerShown: false }}>
      <Tabs.Screen name="index" options={tab('Home')} />
      <Tabs.Screen name="library" options={tab('Library')} />
      <Tabs.Screen name="calendar" options={tab('Calendar')} />
      <Tabs.Screen name="lists" options={tab('Lists')} />
      <Tabs.Screen name="stats" options={tab('Stats')} />
      <Tabs.Screen name="more" options={tab('More')} />
    </Tabs>
  );
}
