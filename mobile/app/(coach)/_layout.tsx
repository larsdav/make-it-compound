import { Platform, Pressable, Text, View } from "react-native";
import { Redirect, Tabs } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useSession } from "../../hooks/useSession";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { TabBar } from "../../components/layout/TabBar";
import { LegalReacceptScreen } from "../../components/LegalReacceptScreen";
import { BootErrorScreen } from "../../components/BootErrorScreen";
import { colors } from "../../constants/colors";
import { MIN_TOUCH_TARGET } from "../../constants/spacing";

/** Lapsed/past-due coach billing banner — the mobile mirror of the web
 *  coach layout's billing redirect. Mobile shows the roster (the server
 *  still enforces invite limits) with a persistent banner instead.
 *
 *  ANDROID (G0 anti-steering hardening 2026-07-22, docs/apple-iap-plan.md):
 *  a coach sub is still a digital subscription, so the banner is
 *  informational only — no billing wording, no tap-through to web billing.
 *  iOS keeps the link as interim until the coach surface is revisited in the
 *  IAP work. */
function LapsedSubBanner({ status }: { status: "past_due" | "cancelled" | "paused" }) {
  const android = Platform.OS === "android";
  const copy = android
    ? status === "past_due"
      ? "Your coach subscription payment didn't go through — new client invites are paused until it's resolved."
      : "Your coach subscription is inactive — new client invites are paused."
    : status === "past_due"
      ? "Your coach subscription payment didn't go through — update billing to keep inviting clients."
      : "Your coach subscription is inactive — reactivate to invite new clients.";
  const inner = (
    <View className="px-4 py-2">
      <Text className="font-sans text-xs font-medium" style={{ color: colors.warning }}>
        ⚠️ {copy}
        {android ? "" : " Tap to manage billing."}
      </Text>
    </View>
  );
  if (android) {
    return (
      <View style={{ backgroundColor: colors.warningSurface, minHeight: MIN_TOUCH_TARGET, justifyContent: "center" }}>
        {inner}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => void WebBrowser.openBrowserAsync("https://makeitcompound.com/coach/settings")}
      className="active:opacity-80"
      style={{ backgroundColor: colors.warningSurface, minHeight: MIN_TOUCH_TARGET, justifyContent: "center" }}
    >
      {inner}
    </Pressable>
  );
}

export default function CoachLayout() {
  const { session, isInitialized, isCoach } = useSession();
  const { staleLegalDocs, coachSubscription, isBootError, refetch } = useCurrentUser();

  if (!isInitialized) return null;
  if (!session) return <Redirect href="/(auth)" />;
  // Coach zone is role-gated (JWT role 'coach'/'admin' — same claim the web
  // middleware checks). Everyone else lands in the consumer app.
  if (!isCoach) return <Redirect href="/(app)" />;

  // Boot never loaded (offline cold start): the coach screens' own queries
  // would all fail too — show a recoverable error rather than an empty shell.
  if (isBootError) return <BootErrorScreen onRetry={() => void refetch()} />;

  // Same legal re-acceptance gate as the consumer zone (boot is shared; the
  // gate appears as soon as the snapshot lands — matching the web
  // middleware, which redirects on the next request after a version bump).
  if (staleLegalDocs.length > 0) {
    return <LegalReacceptScreen staleDocs={staleLegalDocs} />;
  }

  const lapsed =
    coachSubscription &&
    (coachSubscription.status === "past_due" ||
      coachSubscription.status === "cancelled" ||
      coachSubscription.status === "paused")
      ? coachSubscription.status
      : null;

  return (
    <View style={{ flex: 1 }}>
      {lapsed ? <LapsedSubBanner status={lapsed} /> : null}
      <Tabs
        tabBar={(props) => <TabBar {...props} variant="coach" />}
        screenOptions={{ headerShown: false }}
      >
        <Tabs.Screen name="index" options={{ title: "Dashboard" }} />
        <Tabs.Screen name="clients" options={{ title: "Clients" }} />
        <Tabs.Screen name="settings" options={{ title: "Settings" }} />
      </Tabs>
    </View>
  );
}
