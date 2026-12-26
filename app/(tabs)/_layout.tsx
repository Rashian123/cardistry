import { Tabs } from 'expo-router';
import BottomNav from '@/components/BottomNav';

export default function TabsLayout() {
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarShowLabel: false,
        tabBarStyle: { display: 'none' },
      }}
      tabBar={(props) => (
        <BottomNav
          state={props.state as unknown as { index: number; routes: { name: string; key: string }[] }}
          navigateToTab={props.navigateToTab}
        />
      )}
    >
      <Tabs.Screen name="index" />
      <Tabs.Screen name="collections" />
      <Tabs.Screen name="scan" />
      <Tabs.Screen name="favorites" />
      <Tabs.Screen name="stats" />
    </Tabs>
  );
}