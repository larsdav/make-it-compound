import { View, Text } from "react-native";
import { router } from "expo-router";
import { colors } from "@/constants/colors";

/**
 * Compound Plus upsell primitives for mobile.
 *
 * Platform contract (docs/apple-iap-plan.md; Part 2 G4 made Android
 * purchasable): "View plans →" routes to the subscription-settings
 * PlanPicker on BOTH platforms — a real in-app purchase entry point
 * (Base→Plus is a StoreKit crossgrade on iOS / a Play plan change on
 * Android). Never link an external checkout from here, and caller `body`
 * strings still must not name a website (Play anti-steering).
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
      {/* Routes to the in-app plans (settings/subscription hosts the
          PlanPicker) — a real store purchase surface on both platforms. */}
      <Text
        className="font-sans text-xs font-semibold"
        style={{ color: colors.primary }}
        onPress={() => router.push("/(app)/settings/subscription")}
        suppressHighlighting
      >
        View plans →
      </Text>
    </View>
  );
}
