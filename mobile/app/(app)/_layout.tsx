import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { Redirect, Tabs } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useSession } from "../../hooks/useSession";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useRealtime } from "../../hooks/useRealtime";
import { useAuthStore } from "../../stores/auth";
import { registerForPushNotifications } from "../../lib/push";
import { messageForError } from "../../lib/errors/messages";
import { api } from "../../lib/api";
import { TabBar } from "../../components/layout/TabBar";
import { Screen } from "../../components/layout/Screen";
import { LegalReacceptScreen } from "../../components/LegalReacceptScreen";
import { BootErrorScreen } from "../../components/BootErrorScreen";
import { Button, Skeleton, useToast } from "../../components/ui";

/** Subscription gate wall — boot's `gate` is the same server-side answer the
 *  web middleware enforces; mobile must not render product data past it. */
function Paywall({ reason }: { reason: string | null }) {
  const toast = useToast();
  const signOut = useAuthStore((s) => s.signOut);

  const openPortal = async () => {
    try {
      const { url } = await api.billing.portalUrl();
      await WebBrowser.openBrowserAsync(url);
    } catch (err) {
      toast.show({ message: messageForError(err), variant: "error" });
    }
  };

  return (
    <Screen>
      <View className="flex-1 justify-center px-6">
        <Text className="text-5xl">🔒</Text>
        <Text className="mt-4 font-sans text-2xl font-bold text-foreground">
          Your subscription needs attention
        </Text>
        <Text className="mt-2 font-sans text-base text-muted-foreground">
          {reason === "past_due"
            ? "Your last payment didn't go through. Update your payment method to get back in."
            : "An active subscription is required to use Compound. Manage your plan to continue."}
        </Text>
        <View className="mt-6 gap-3">
          <Button onPress={() => void openPortal()}>Manage subscription</Button>
          <Button variant="ghost" onPress={() => void signOut()}>
            Sign out
          </Button>
        </View>
      </View>
    </Screen>
  );
}

function BootSkeleton() {
  return (
    <Screen>
      <View className="gap-4 px-4 pt-4">
        <Skeleton width={180} height={24} />
        <Skeleton width="100%" height={180} borderRadius={16} />
        <Skeleton width="100%" height={64} borderRadius={16} />
        <Skeleton width="100%" height={64} borderRadius={16} />
      </View>
    </Screen>
  );
}

export default function AppLayout() {
  const { session, isInitialized, isCoach, mfaRequired, mfaEnrollRequired } = useSession();
  const { profile, gate, staleLegalDocs, isLoading, isBootError, refetch } = useCurrentUser();
  const [pushRegistered, setPushRegistered] = useState(false);

  // Register the native push token once per signed-in launch.
  useEffect(() => {
    if (session && !pushRegistered) {
      setPushRegistered(true);
      void registerForPushNotifications();
    }
  }, [session, pushRegistered]);

  // Live invalidation socket (NotificationHub DO) — foreground only.
  useRealtime(Boolean(session) && gate === "allow");

  if (!isInitialized) return null; // splash screen holds during init
  if (!session) return <Redirect href="/(auth)" />;
  // MFA is mandatory: no factor yet → enroll before any product data renders
  // (mirror of web `completePostAuth`'s no-factor→/auth/mfa/enroll).
  if (mfaEnrollRequired) return <Redirect href="/(auth)/mfa-enroll" />;
  // Enrolled-but-unchallenged (aal1) session → complete 2FA before any
  // product data renders. Closes the app-restart bypass: a restored session
  // is aal1 until the user passes the TOTP challenge. (Mirror of the web
  // middleware's MFA gate.)
  if (mfaRequired) return <Redirect href="/(auth)/mfa" />;

  // Wait for the boot snapshot before gating decisions (skeleton, no spinner).
  if (isLoading) return <BootSkeleton />;

  // Boot never loaded (offline cold start). Show a recoverable error instead
  // of falling through with an empty gate — rendering the tabs here would both
  // bypass the subscription wall and bottom out in a blank screen when the
  // child queries also fail.
  if (isBootError) return <BootErrorScreen onRetry={() => void refetch()} />;

  // Updated Terms/Privacy block everything — the mobile mirror of the web
  // middleware's /app/legal/reaccept gate (accepting refetches boot, which
  // clears staleLegalDocs and drops this screen).
  if (staleLegalDocs.length > 0) {
    return <LegalReacceptScreen staleDocs={staleLegalDocs} />;
  }

  // New users finish onboarding before anything else — but coaches skip the
  // CONSUMER wizard, mirroring the web middleware's coach bypass
  // (middleware.ts "Onboarding gate"). Mobile has no /coach/onboarding
  // plan-selection route, so an un-onboarded coach falls through to the
  // subscription gate below (lapsed → Paywall) and the coach zone's own
  // banner, never the consumer onboarding flow — which would force a coach
  // through a completed-budget loop (2026-06-17 trapped-coach incident).
  if (profile && profile.onboardingCompletedAt === null && !isCoach) {
    return <Redirect href="/onboarding/welcome" />;
  }

  if (gate !== null && gate !== "allow") {
    return <Paywall reason={gate === "block" ? "blocked" : "past_due"} />;
  }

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
      {/* The screens below live under the tab navigator but get no tab —
          reached from the dashboard header/quick links. The custom TabBar
          skips unknown names. */}
      <Tabs.Screen name="settings" options={{ title: "Settings" }} />
      <Tabs.Screen name="goals" options={{ title: "Goals" }} />
      <Tabs.Screen name="debts" options={{ title: "Debts" }} />
      <Tabs.Screen name="reports" options={{ title: "Reports" }} />
      <Tabs.Screen name="net-worth" options={{ title: "Net Worth" }} />
      <Tabs.Screen name="notifications" options={{ title: "Notifications" }} />
      <Tabs.Screen name="subscriptions" options={{ title: "Subscriptions" }} />
      <Tabs.Screen name="bills" options={{ title: "Bills" }} />
      <Tabs.Screen name="forecast" options={{ title: "Forecast" }} />
      <Tabs.Screen name="analytics" options={{ title: "Analytics" }} />
      <Tabs.Screen name="taxes" options={{ title: "Taxes" }} />
      <Tabs.Screen name="interest" options={{ title: "Interest Paid" }} />
      <Tabs.Screen name="calculator" options={{ title: "Calculator" }} />
      <Tabs.Screen name="ask" options={{ title: "Ask" }} />
    </Tabs>
  );
}
