import { Redirect, Tabs } from "expo-router";
import { useSession } from "../../hooks/useSession";
import { TabBar } from "../../components/layout/TabBar";

export default function CoachLayout() {
  const { session, isInitialized, isCoach } = useSession();

  if (!isInitialized) return null;
  if (!session) return <Redirect href="/(auth)" />;
  // Coach zone is role-gated (JWT role 'coach'/'admin' — same claim the web
  // middleware checks). Everyone else lands in the consumer app.
  if (!isCoach) return <Redirect href="/(app)" />;

  return (
    <Tabs
      tabBar={(props) => <TabBar {...props} variant="coach" />}
      screenOptions={{ headerShown: false }}
    >
      <Tabs.Screen name="index" options={{ title: "Dashboard" }} />
      <Tabs.Screen name="clients" options={{ title: "Clients" }} />
      <Tabs.Screen name="settings" options={{ title: "Settings" }} />
    </Tabs>
  );
}
