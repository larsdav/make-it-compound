import { Platform, View, Text } from "react-native";
import { colors } from "@/constants/colors";

/**
 * Compound Plus upsell primitives for mobile.
 *
 * STORE-SAFE / informational only: mobile has no in-app checkout, so a Plus
 * upsell NEVER offers a purchase button or an external checkout link. Platform
 * copy differs (G0 hardening 2026-07-22, docs/apple-iap-plan.md):
 * - ANDROID (live on Play): the card names the feature as Plus and STOPS —
 *   no domain line, and caller `body` strings must not say where to
 *   purchase/manage the plan (Play anti-steering).
 * - iOS: keeps the plain-text domain line — interim until Phase 4 turns Plus
 *   upsells into real IAP entry points.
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
        <Text className="font-sans text-xs font-semibold text-foreground">makeitcompound.com</Text>
      )}
    </View>
  );
}
