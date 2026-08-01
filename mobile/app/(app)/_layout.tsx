import { useEffect, useRef, useState } from "react";
import { AppState, Linking, Platform, ScrollView, Text, View } from "react-native";
import { Redirect, Tabs, router } from "expo-router";
import * as Notifications from "expo-notifications";
import { useSession } from "../../hooks/useSession";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useRealtime } from "../../hooks/useRealtime";
import { useSessionFollow } from "../../hooks/useSessionFollow";
import { useAuthStore } from "../../stores/auth";
import {
  performPushTap,
  pushNotificationType,
  registerForPushNotifications,
  registerForPushNotificationsIfGranted,
} from "../../lib/push";
import { recordPrimingDeclined, recordPrimingShown, shouldShowPushPriming } from "../../lib/push-priming";
import { trackEvent } from "../../lib/analytics";
import { pendingColdStartTap } from "../_layout";
import { TabBar } from "../../components/layout/TabBar";
import { Screen } from "../../components/layout/Screen";
import { LegalReacceptScreen } from "../../components/LegalReacceptScreen";
import { BootErrorScreen } from "../../components/BootErrorScreen";
import { PushPrimingModal } from "../../components/PushPrimingModal";
import { Button, Skeleton } from "../../components/ui";
import { PlanPicker } from "../../components/billing/PlanPicker";
import { canPurchaseSubscription, isIapAvailable } from "../../lib/iap";

/** Subscription gate wall — boot's `gate` is the same server-side answer the
 *  web middleware enforces; mobile must not render product data past it.
 *
 *  STORE COMPLIANCE (updated 2026-07-22 — G0 of docs/apple-iap-plan.md): the
 *  app still sells nothing in-app and shows NO tappable purchase link, but
 *  the two stores now demand DIFFERENT copy:
 *  - ANDROID (live on Play): Google permits consumption-only apps but bans
 *    steering — any language naming an external place to purchase/manage the
 *    subscription. Android branches below are Netflix-style ("can't be
 *    purchased in the app") with NO domain mention. Never reintroduce a URL
 *    or "on our website" into an Android-visible string here.
 *  - iOS (build 66 REJECTED under 3.1.1 on 2026-07-22): the plain-text-domain
 *    "store-safe" approach was NOT accepted — Apple requires native IAP for a
 *    subscription-gated consumer app, full stop. The iOS copy below is
 *    interim; this wall becomes the IAP PlanPicker in Phase 4 of
 *    docs/apple-iap-plan.md.
 *  `no_subscription` should be transient (the boot endpoint's
 *  ensureUserBootstrap starts the 14-day card-free local trial BEFORE the
 *  gate is computed, 2026-07-07) — kept for the rare bootstrap-failure case;
 *  `trial_expired` is the normal post-trial state. (External-link-program
 *  context + re-evaluation trigger: mobile/docs/web-parity-gaps.md billing
 *  row.) */
function Paywall({ reason, isCoach = false }: { reason: string | null; isCoach?: boolean }) {
  const signOut = useAuthStore((s) => s.signOut);
  // Same boot query the layout reads (cached) — provider/coverage decide the
  // purchase UI, and refetch flips the gate in place after a purchase.
  const { subscription, sponsorship, householdCovered, planTier, refetch } = useCurrentUser();

  // no_subscription should be transient (boot starts the card-free trial
  // before computing the gate, 2026-07-07) — kept for the bootstrap-failure
  // case. trial_expired is the normal post-trial state. Coaches manage
  // billing on the web regardless.
  const needsTrial = reason === "no_subscription" && !isCoach;
  const trialEnded = reason === "trial_expired" && !isCoach;

  const android = Platform.OS === "android";
  // Consumers on the trial-ended / lapsed walls buy IN-APP on both platforms
  // (Phase 4 iOS, Part 2 G4 Android — docs/apple-iap-plan.md). past_due
  // stays copy-only: the fix is the EXISTING sub's payment method, never a
  // second purchase.
  const applePastDue  = reason === "past_due" && subscription?.billingProvider === "apple";
  const googlePastDue = reason === "past_due" && subscription?.billingProvider === "google";
  const playManageUrl = `https://play.google.com/store/account/subscriptions?sku=${planTier === "plus" ? "plus" : "base"}&package=com.makeitcompound.app`;
  const showPicker =
    isIapAvailable &&
    !isCoach &&
    (trialEnded || (!needsTrial && reason !== "past_due")) &&
    canPurchaseSubscription({ subscription, sponsorship, householdCovered });

  // Android fallback strings stay URL-FREE (Play anti-steering, G0) — never
  // reintroduce a website mention into an Android-visible branch here.
  let body: string;
  if (needsTrial) {
    body = android
      ? "Your free trial starts automatically when your account is set up — no card needed. If you keep seeing this, sign in once on the web, then come back here."
      : "Your free trial starts automatically when your account is set up — no card needed. If you keep seeing this, sign in once at makeitcompound.com, then come back here.";
  } else if (trialEnded) {
    body = showPicker
      ? "Everything you set up is saved. Choose a plan below to pick up right where you left off."
      : android
        ? "Everything you set up is saved and will be here whenever your subscription is active."
        : "Everything you set up is saved. Choose a plan at makeitcompound.com to pick up right where you left off, then return here.";
  } else if (reason === "past_due") {
    body = applePastDue
      ? "Your last payment didn't go through. Update your payment method in your App Store settings, then return here."
      : googlePastDue
        ? "Your last payment didn't go through. Update your payment method in Google Play, then return here."
        : android
          ? "Your last payment didn't go through. Once your payment method is updated, you'll pick up right where you left off — payment methods can't be updated in the app."
          : "Your last payment didn't go through. Update your payment method at makeitcompound.com, then return here.";
  } else {
    body = showPicker
      ? "An active subscription is required to use Compound. Choose a plan below to continue."
      : android
        ? "An active subscription is required to use Compound. Subscriptions can't be purchased or managed in the app."
        : "An active subscription is required to use Compound. Manage your plan at makeitcompound.com, then return here.";
  }

  return (
    <Screen>
      <ScrollView
        contentContainerStyle={{ flexGrow: 1, justifyContent: "center", paddingHorizontal: 24, paddingVertical: 32 }}
      >
        <Text className="text-5xl">{needsTrial ? "🌱" : "🔒"}</Text>
        <Text className="mt-4 font-sans text-2xl font-bold text-foreground">
          {needsTrial
            ? "Finish Setting Up on the Web"
            : trialEnded
              ? "Your Free Trial Has Ended"
              : "Your Subscription Needs Attention"}
        </Text>
        <Text className="mt-2 font-sans text-base text-muted-foreground">
          {body}
        </Text>
        {showPicker && (
          <View className="mt-6">
            <PlanPicker onPurchased={() => void refetch()} />
          </View>
        )}
        {applePastDue && (
          <View className="mt-6">
            <Button onPress={() => void Linking.openURL("https://apps.apple.com/account/subscriptions")}>
              Manage in App Store
            </Button>
          </View>
        )}
        {googlePastDue && (
          <View className="mt-6">
            <Button onPress={() => void Linking.openURL(playManageUrl)}>
              Manage in Google Play
            </Button>
          </View>
        )}
        {!android && !showPicker && !applePastDue && (
          <Text className="mt-4 font-sans text-base font-semibold text-foreground">
            makeitcompound.com
          </Text>
        )}
        <View className="mt-6 gap-3">
          <Button variant="ghost" onPress={() => void signOut()}>
            Sign Out
          </Button>
        </View>
      </ScrollView>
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
  const {
    profile,
    gate,
    gateReason,
    staleLegalDocs,
    isLoading,
    isBootError,
    refetch,
    unreadCount,
  } = useCurrentUser();
  const [pushRegistered, setPushRegistered] = useState(false);
  const [showPushPriming, setShowPushPriming] = useState(false);
  // Guard so we only consume the cold-start tap / check push priming once per mount.
  const coldStartHandled = useRef(false);
  const primingChecked = useRef(false);

  // Silent token (re)registration once per signed-in launch — never prompts.
  // The cold OS permission ask instead goes through the priming modal below,
  // which calls registerForPushNotifications() (the prompting variant) with
  // context. This still keeps an already-granted token fresh on every boot
  // (reinstall, OS-level token rotation).
  useEffect(() => {
    if (session && !pushRegistered) {
      setPushRegistered(true);
      void registerForPushNotificationsIfGranted();
    }
  }, [session, pushRegistered]);

  // Consume a cold-start notification tap (parked in the root layout before
  // the navigator tree was ready). We wait until the app is fully in the
  // authenticated, gate-passed state — i.e. session exists, boot has loaded,
  // and gate is "allow" — before navigating, so auth/sub checks complete first.
  const appReady =
    isInitialized &&
    Boolean(session) &&
    !mfaEnrollRequired &&
    !mfaRequired &&
    !isLoading &&
    !isBootError &&
    staleLegalDocs.length === 0 &&
    (gate === null || gate === "allow") &&
    !(profile && profile.onboardingCompletedAt === null && !isCoach);

  useEffect(() => {
    if (!appReady || coldStartHandled.current) return;
    const response = pendingColdStartTap.current;
    if (!response) return;
    coldStartHandled.current = true;
    pendingColdStartTap.current = null;
    const data = response.notification.request.content.data;
    const target = performPushTap(data, (href) =>
      router.navigate(href as Parameters<typeof router.navigate>[0]),
    );
    trackEvent("push_notification_tapped", {
      notification_type: pushNotificationType(data),
      screen_navigated_to: target ?? "none",
    });
  }, [appReady]);

  // Push-permission priming: once the app is fully in its normal
  // authenticated state (not mid-boot/paywall/onboarding), ask
  // lib/push-priming's gate whether to show the soft in-app ask before the
  // real OS prompt. Checked once per mount — an enable/decline answer either
  // way shouldn't re-surface the modal again this session.
  useEffect(() => {
    if (!appReady || primingChecked.current) return;
    primingChecked.current = true;
    shouldShowPushPriming()
      .then((show) => setShowPushPriming(show))
      .catch(() => {
        // Fail closed — never show on an unexpected error.
      });
  }, [appReady]);

  // App-icon badge sync: the foreground notification handler sets
  // shouldSetBadge: true on receipt (lib/push.ts), but nothing previously
  // cleared it as notifications were read in-app — the badge only ever grew.
  // Mirror the server's unread count on every change and whenever the app
  // returns to the foreground (covers reads that happened elsewhere, e.g. a
  // push tap while backgrounded, or clearing them on the web).
  useEffect(() => {
    const syncBadge = () => {
      Notifications.setBadgeCountAsync(unreadCount ?? 0).catch(() => {});
    };
    syncBadge();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") syncBadge();
    });
    return () => sub.remove();
  }, [unreadCount]);

  // Live invalidation socket (NotificationHub DO) — foreground only.
  useRealtime(Boolean(session) && gate === "allow");

  // Live session mode: receive coach screen-push events and navigate the client.
  useSessionFollow(Boolean(session) && gate === "allow" && !isCoach);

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

  // Subscription gate FIRST (2026-06-24, kept under the 2026-07-07 card-free
  // local trial): boot's ensureUserBootstrap starts the 14-day trial before
  // the gate is computed, so a brand-new user passes straight through to
  // onboarding — the Paywall now mostly serves expired trials (trial_expired)
  // and lapsed subs, mirroring the web middleware. The Paywall branches on
  // `gateReason`. Applies to coaches too (a lapsed coach sub → Paywall), but
  // the consumer trial copy is suppressed for them (`isCoach`) — coaches
  // manage billing on web.
  if (gate !== null && gate !== "allow") {
    return <Paywall reason={gateReason} isCoach={isCoach} />;
  }

  // New users finish onboarding next (consumers only; coaches skip the wizard,
  // mirroring the web coach bypass — Mobile has no /coach/onboarding route, so
  // an un-onboarded coach falls through to their zone + banner, never the
  // consumer onboarding flow; 2026-06-17 trapped-coach incident).
  if (profile && profile.onboardingCompletedAt === null && !isCoach) {
    return <Redirect href="/onboarding/welcome" />;
  }

  const handleEnablePush = () => {
    void recordPrimingShown();
    void registerForPushNotifications();
    setShowPushPriming(false);
  };

  const handleDismissPriming = () => {
    void recordPrimingDeclined();
    setShowPushPriming(false);
  };

  return (
    <>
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
        <Tabs.Screen name="progress" options={{ title: "Progress" }} />
        <Tabs.Screen name="wrapped" options={{ title: "Wrapped" }} />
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
      {/* Soft in-app ask before the real OS permission dialog — gated by
          lib/push-priming.ts; see the shouldShowPushPriming effect above. */}
      <PushPrimingModal
        isOpen={showPushPriming}
        onEnable={handleEnablePush}
        onDismiss={handleDismissPriming}
      />
    </>
  );
}
