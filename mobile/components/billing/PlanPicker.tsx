import { useCallback, useEffect, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import * as WebBrowser from "expo-web-browser";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { Button, Skeleton, useToast } from "@/components/ui";
import { colors } from "@/constants/colors";
import { messageForError } from "@/lib/errors/messages";
import {
  IAP_USER_CANCELLED,
  loadPlanOptions,
  purchaseSubscription,
  restoreSubscriptions,
  type PlanOption,
} from "@/lib/iap";

/**
 * Store subscription picker — StoreKit on iOS, Play Billing on Android
 * (callers gate on `isIapAvailable` + `canPurchaseSubscription`).
 *
 * Store-review requirements carried here (Apple 3.1.1/3.1.2; Play parity):
 * store-localized prices (never hardcoded dollars), a Restore Purchases
 * affordance, the auto-renewal disclosure, and Terms/Privacy links.
 *
 * Purchase analytics are deliberately NOT client-tracked — the server's
 * store sync emits subscription_started/cancelled (client events would
 * double-count).
 */
export function PlanPicker({ onPurchased }: { onPurchased: () => void }) {
  const { user } = useCurrentUser();
  const toast = useToast();
  const android = Platform.OS === "android";
  const storeName = android ? "Google Play" : "the App Store";

  const [options, setOptions] = useState<PlanOption[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [period, setPeriod] = useState<"monthly" | "annual">("monthly");
  const [purchasingSku, setPurchasingSku] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);

  const load = useCallback(() => {
    setLoadError(false);
    setOptions(null);
    loadPlanOptions()
      .then(setOptions)
      .catch(() => setLoadError(true));
  }, []);
  useEffect(load, [load]);

  const busy = purchasingSku !== null || restoring;

  const buy = async (option: PlanOption) => {
    if (!user?.id || busy) return;
    setPurchasingSku(option.sku + option.plan);
    try {
      await purchaseSubscription(option.sku, user.id, option.offerToken);
      toast.show({ message: "You're all set — welcome to Compound!", variant: "success" });
      onPurchased();
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === "purchase_pending") {
        // Slow payment method (Android) — not a failure; access lands when
        // Google confirms (RTDN → server sync).
        toast.show({ message: messageForError(err), variant: "info" });
      } else if (code !== IAP_USER_CANCELLED) {
        // `transaction_not_found` after retries = store-side propagation lag;
        // the shared slug carries transactions-screen copy, so override here.
        const message =
          code === "transaction_not_found"
            ? "Your purchase is still processing. Give it a moment, then tap Restore Purchases."
            : messageForError(err);
        toast.show({ message, variant: "error" });
      }
    } finally {
      setPurchasingSku(null);
    }
  };

  const restore = async () => {
    if (busy) return;
    setRestoring(true);
    try {
      const restored = await restoreSubscriptions();
      if (restored > 0) {
        toast.show({ message: "Purchases restored.", variant: "success" });
        onPurchased();
      } else {
        toast.show({
          message: android
            ? "No purchases to restore on this Google account."
            : "No purchases to restore on this Apple ID.",
          variant: "info",
        });
      }
    } catch (err) {
      toast.show({ message: messageForError(err), variant: "error" });
    } finally {
      setRestoring(false);
    }
  };

  if (loadError) {
    return (
      <View className="rounded-xl bg-surface p-4">
        <Text className="font-sans text-sm text-muted-foreground">
          {`Plans couldn't be loaded from ${storeName}.`}
        </Text>
        <Button variant="secondary" onPress={load} style={{ marginTop: 12 }}>
          Try Again
        </Button>
      </View>
    );
  }

  if (!options) {
    return (
      <View className="gap-3">
        <Skeleton width={180} height={32} borderRadius={999} />
        <Skeleton width="100%" height={132} borderRadius={16} />
        <Skeleton width="100%" height={132} borderRadius={16} />
      </View>
    );
  }

  const forPeriod = options.filter((o) => o.plan === period);
  const base = forPeriod.find((o) => o.tier === "base");
  const plus = forPeriod.find((o) => o.tier === "plus");
  const per = period === "monthly" ? "/month" : "/year";

  const tierCard = (option: PlanOption | undefined, title: string, blurb: string, highlight: boolean) => {
    if (!option) return null;
    return (
      <View
        className="rounded-2xl p-4 gap-2"
        style={{
          backgroundColor: colors.surface,
          borderWidth: 1,
          borderColor: highlight ? colors.gold : colors.border,
        }}
      >
        <View className="flex-row items-center justify-between">
          <Text className="font-sans text-base font-bold text-foreground">{title}</Text>
          {highlight && (
            <View style={{ backgroundColor: colors.gold, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>
              <Text style={{ color: colors.onPrimary, fontSize: 10, fontWeight: "700" }}>PLUS</Text>
            </View>
          )}
        </View>
        <Text className="font-sans text-2xl font-bold text-foreground">
          {option.displayPrice}
          <Text className="text-sm font-normal text-muted-foreground">{per}</Text>
        </Text>
        <Text className="font-sans text-xs text-muted-foreground">{blurb}</Text>
        <Button
          onPress={() => void buy(option)}
          loading={purchasingSku === option.sku + option.plan}
          disabled={busy}
        >
          {`Subscribe to ${title}`}
        </Button>
      </View>
    );
  };

  return (
    <View className="gap-3">
      {/* Billing-period toggle */}
      <View className="flex-row self-start rounded-full p-1" style={{ backgroundColor: colors.muted }}>
        {(["monthly", "annual"] as const).map((p) => (
          <Pressable
            key={p}
            accessibilityRole="button"
            onPress={() => setPeriod(p)}
            className="rounded-full px-4 py-1.5"
            style={period === p ? { backgroundColor: colors.surface } : undefined}
          >
            <Text
              className="font-sans text-xs font-semibold"
              style={{ color: period === p ? colors.foreground : colors.mutedForeground }}
            >
              {p === "monthly" ? "Monthly" : "Annual"}
            </Text>
          </Pressable>
        ))}
      </View>

      {tierCard(
        base,
        "Compound Base",
        "Bank-connected budgeting, coaching, goals, debts, and progress tracking.",
        false,
      )}
      {tierCard(
        plus,
        "Compound Plus",
        "Everything in Base, plus Ask AI, receipt scanning, live investment sync, precise bill tracking, and automatic home value.",
        true,
      )}

      <Pressable accessibilityRole="button" onPress={() => void restore()} disabled={busy} hitSlop={8}>
        <Text className="font-sans text-sm font-semibold text-center" style={{ color: colors.primary }}>
          {restoring ? "Restoring…" : "Restore Purchases"}
        </Text>
      </Pressable>

      {/* Auto-renew disclosures (Apple 3.1.2; Play parity) */}
      <Text className="font-sans text-[11px] leading-4 text-center text-muted-foreground">
        {android
          ? "Subscriptions renew automatically until cancelled. Cancel anytime in Google Play subscriptions; payment is charged to your Google account."
          : "Subscriptions renew automatically until cancelled. Cancel anytime in your App Store settings; payment is charged to your Apple Account."}{" "}
        <Text
          style={{ color: colors.primary }}
          onPress={() => void WebBrowser.openBrowserAsync("https://makeitcompound.com/terms")}
        >
          Terms
        </Text>
        {" · "}
        <Text
          style={{ color: colors.primary }}
          onPress={() => void WebBrowser.openBrowserAsync("https://makeitcompound.com/privacy")}
        >
          Privacy
        </Text>
      </Text>
    </View>
  );
}
