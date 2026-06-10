import { Redirect, Tabs } from "expo-router";
import { useSession } from "../../hooks/useSession";
import { TabBar } from "../../components/layout/TabBar";

export default function AppLayout() {
  const { session, isInitialized } = useSession();

  if (!isInitialized) return null; // splash screen holds during init
  if (!session) return <Redirect href="/(auth)" />;

  return (
    <Tabs
      tabBar={(props) => <TabBar {...props} variant="consumer" />}
      screenOptions={{ headerShown: false }}
    >
      <Tabs.Screen name="index" options={{ title: "Home" }} />
      <Tabs.Screen name="budget" options={{ title: "Budget" }} />
      <Tabs.Screen name="transactions" options={{ title: "Transactions" }} />
      <Tabs.Screen name="accounts" options={{ title: "Accounts" }} />
      <Tabs.Screen name="coach" options={{ title: "Coach" }} />
      {/* settings lives under the tab navigator but gets no tab — reached
          from the dashboard header. The custom TabBar skips unknown names. */}
      <Tabs.Screen name="settings" options={{ title: "Settings" }} />
    </Tabs>
  );
}
