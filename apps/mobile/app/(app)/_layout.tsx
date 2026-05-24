/**
 * Tab navigation for the authenticated app surface.
 *
 * On first mount in this group:
 *   - Boots the app via /api/mobile/boot (subscription gate, profile)
 *   - Checks the version gate (/api/mobile/version) and bounces to the
 *     forced-upgrade screen if blocked
 *   - Registers a push token (no-op when permission denied or sim)
 */

import { Tabs, useRouter } from "expo-router";
import { useEffect } from "react";
import * as Application from "expo-application";
import { Platform } from "react-native";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { boot, checkVersion } from "@/api/endpoints";
import { compareVersion } from "@/util/compareVersion";
import { registerForPushNotifications } from "@/push/registration";

export default function AppLayout() {
  const router = useRouter();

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

        // Version gate first — if blocked, the boot response is irrelevant.
        if (versionRes?.blocked && compareVersion(appVersion, versionRes.minimum) < 0) {
          router.replace({
            pathname: "/update-required",
            params:   { storeUrl: versionRes.storeUrl, minimum: versionRes.minimum },
          });
          return;
        }

        // Subscription gate.
        if (bootRes && bootRes.gate === "redirect" && bootRes.gateRedirect) {
          // We don't have a billing settings screen yet; until then,
          // surface in the next sprint. Logging for now.
          console.warn("[boot] gate redirect:", bootRes.gateRedirect, bootRes.gateReason);
        }

        // Push registration (no-op on sim / permission denied).
        await registerForPushNotifications({ appVersion });
      } catch (err) {
        console.error("[boot] failed:", err);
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
      <Tabs.Screen name="index"        options={{ title: "Dashboard",    headerTitle: "Compound" }} />
      <Tabs.Screen name="accounts"     options={{ title: "Accounts" }} />
      <Tabs.Screen name="transactions" options={{ title: "Activity" }} />
      <Tabs.Screen name="settings"     options={{ title: "Settings" }} />
    </Tabs>
  );
}
