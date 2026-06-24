import { View, Text } from "react-native";
import { colors } from "@/constants/colors";

/**
 * Compound Plus upsell primitives for mobile.
 *
 * STORE-SAFE / informational only (2026-06-24): mobile has no in-app checkout
 * (Apple/Google billing rules — see app/(app)/_layout.tsx Paywall), so a Plus
 * upsell here NEVER offers a purchase button or an external checkout link. It
 * marks a feature as Plus and points the user to the website to manage their
 * plan — the same pattern as the subscription gate Paywall.
 *
 * `PlusBadge` — a small gold "Plus" pill to mark a gated affordance.
 * `PlusUpsellCard` — an informational card explaining the feature is Plus and
 *  that it's managed on the web. Both read `colors` inside render (theme-dynamic;
 *  never snapshot at module level).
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
      <Text className="font-sans text-xs font-semibold text-foreground">makeitcompound.com</Text>
    </View>
  );
}
