import { Platform, View, Text } from "react-native";
import { router } from "expo-router";
import { colors } from "@/constants/colors";

/**
 * Compound Plus upsell primitives for mobile.
 *
 * Platform contract (docs/apple-iap-plan.md):
 * - ANDROID (live on Play): the card names the feature as Plus and STOPS —
 *   no link, no domain, and caller `body` strings must not say where to
 *   purchase/manage the plan (Play anti-steering, G0 2026-07-22). This holds
 *   until Play Billing (Part 2) ships real purchase UI.
 * - iOS (Phase 4, 2026-07-27): "View plans →" routes to the subscription
 *   settings PlanPicker — a real IAP entry point; Base→Plus is a StoreKit
 *   crossgrade. Never link an external checkout from here.
 *
 * `PlusBadge` — a small gold "Plus" pill to mark a gated affordance.
 * `PlusUpsellCard` — an informational card explaining the feature is Plus.
 *  Both read `colors` inside render (theme-dynamic; never snapshot at module
 *  level).
 */

export function PlusBadge() {
  return (
    <View
      style={{ backgroundColor: colors.gold, borderRadius: 999, paddingHorizontal: 6, paddingVertical: 1 }}
    >
      <Text style={{ color: colors.onPrimary, fontSize: 10, fontWeight: "700" }}>Plus</Text>
    </View>
  );
}

export function PlusUpsellCard({ title, body }: { title: string; body: string }) {
  return (
    <View
      className="rounded-xl p-3 gap-1.5"
      style={{ backgroundColor: colors.warningSurface }}
    >
      <View className="flex-row items-center gap-2">
        <PlusBadge />
        <Text className="font-sans text-sm font-semibold" style={{ color: colors.warning }}>
          {title}
        </Text>
      </View>
      <Text className="font-sans text-xs text-muted-foreground">{body}</Text>
      {Platform.OS !== "android" && (
        // iOS: route to the in-app plans (settings/subscription hosts the
        // PlanPicker; Base→Plus is a StoreKit crossgrade). Android shows
        // nothing purchase-adjacent (Play anti-steering, G0).
        <Text
          className="font-sans text-xs font-semibold"
          style={{ color: colors.primary }}
          onPress={() => router.push("/(app)/settings/subscription")}
          suppressHighlighting
        >
          View plans →
        </Text>
      )}
    </View>
  );
}
