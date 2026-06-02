/**
 * Tab navigation for the authenticated app surface.
 *
 * Bottom tabs (5):
 *   1. Home     (dashboard)
 *   2. Activity (transactions)
 *   3. Budget
 *   4. Goals
 *   5. More     (settings, accounts, debts, subscriptions, taxes, insights)
 *
 * On first mount: boots via /api/mobile/boot + checks version gate +
 * registers push token. Tabs with detail screens are wrapped in folders
 * so file-based routing finds the index.
 */

import { Tabs, useRouter } from "expo-router";
import { useEffect } from "react";
import * as Application from "expo-application";
import { Platform } from "react-native";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { boot, checkVersion } from "@/api/endpoints";
import { compareVersion } from "@/util/compareVersion";
import { registerForPushNotifications, configureNotificationPresentation } from "@/push/registration";
import { useNotificationTapHandler } from "@/push/tapHandler";
import { captureException } from "@/observability/sentry";

export default function AppLayout() {
  const router = useRouter();
  useNotificationTapHandler();

  useEffect(() => {
    let cancelled = false;
    const platform = (Platform.OS === "ios" ? "ios" : "android") as "ios" | "android";
    const appVersion = Application.nativeApplicationVersion ?? "0.0.0";

    (async () => {
      try {
        const [bootRes, versionRes] = await Promise.all([
          boot().catch(() => null),
          checkVersion(platform, appVersion).catch(() => null),
        ]);
        if (cancelled) return;

        if (versionRes?.blocked && compareVersion(appVersion, versionRes.minimum) < 0) {
          router.replace({
            pathname: "/update-required",
            params:   { storeUrl: versionRes.storeUrl, minimum: versionRes.minimum },
          });
          return;
        }

        // First-run onboarding gate. Once the user completes the flow,
        // /api/onboarding/complete sets onboardingCompletedAt; boot
        // returns it so we bypass this on subsequent launches.
        if (bootRes?.profile && bootRes.profile.onboardingCompletedAt == null) {
          router.replace("/(app)/onboarding");
          return;
        }

        configureNotificationPresentation();
        await registerForPushNotifications({ appVersion });
      } catch (err) {
        captureException(err, { area: "boot" });
      }
    })();

    return () => { cancelled = true; };
  }, [router]);

  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor:   colors.brand.green,
        tabBarInactiveTintColor: colors.text.muted,
        tabBarStyle: {
          backgroundColor: colors.surface.card,
          borderTopColor:  colors.surface.border,
          height:          Platform.OS === "ios" ? 88 : 64,
          paddingTop:      8,
        },
        tabBarLabelStyle: { ...typography.caption, fontWeight: "500" },
        headerStyle:      { backgroundColor: colors.surface.background },
        headerTitleStyle: { ...typography.h2, color: colors.brand.green },
        headerShadowVisible: false,
      }}
    >
      <Tabs.Screen name="index"        options={{ title: "Home",     headerTitle: "Compound" }} />
      <Tabs.Screen name="transactions" options={{ title: "Activity" }} />
      <Tabs.Screen name="budget"       options={{ title: "Budget" }} />
      <Tabs.Screen name="goals"        options={{ title: "Goals",    headerShown: false }} />
      <Tabs.Screen name="more"         options={{ title: "More",     headerShown: false }} />

      {/* Detail / hidden routes (still under (app) so RouteGuard treats
          them as authenticated, but not surfaced in the tab bar). */}
      <Tabs.Screen name="accounts"  options={{ href: null, headerShown: false }} />
      <Tabs.Screen name="debts"     options={{ href: null, headerShown: false }} />
      <Tabs.Screen name="recurring" options={{ href: null }} />
      <Tabs.Screen name="taxes"     options={{ href: null }} />
      <Tabs.Screen name="insights"  options={{ href: null }} />
      <Tabs.Screen name="settings"  options={{ href: null, headerShown: false }} />
      <Tabs.Screen name="notifications" options={{ href: null }} />
      <Tabs.Screen name="tx"        options={{ href: null, headerShown: false }} />
      <Tabs.Screen name="connect"   options={{ href: null }} />
      <Tabs.Screen name="billing"   options={{ href: null }} />
      <Tabs.Screen name="onboarding" options={{ href: null, headerShown: false }} />
    </Tabs>
  );
}
