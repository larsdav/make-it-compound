import { Redirect, Tabs } from "expo-router";
import { useSession } from "../../hooks/useSession";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { TabBar } from "../../components/layout/TabBar";
import { LegalReacceptScreen } from "../../components/LegalReacceptScreen";

export default function CoachLayout() {
  const { session, isInitialized, isCoach } = useSession();
  const { staleLegalDocs } = useCurrentUser();

  if (!isInitialized) return null;
  if (!session) return <Redirect href="/(auth)" />;
  // Coach zone is role-gated (JWT role 'coach'/'admin' — same claim the web
  // middleware checks). Everyone else lands in the consumer app.
  if (!isCoach) return <Redirect href="/(app)" />;

  // Same legal re-acceptance gate as the consumer zone (boot is shared; the
  // gate appears as soon as the snapshot lands — matching the web
  // middleware, which redirects on the next request after a version bump).
  if (staleLegalDocs.length > 0) {
    return <LegalReacceptScreen staleDocs={staleLegalDocs} />;
  }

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
