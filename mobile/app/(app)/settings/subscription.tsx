import { Linking, Platform, ScrollView, Text, View } from "react-native";
import { formatDate } from "@compound/shared";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { ClientInvoicesCard } from "@/components/ClientInvoicesCard";
import { Badge, Button, Card } from "@/components/ui";
import { PlanPicker } from "@/components/billing/PlanPicker";
import { canPurchaseSubscription } from "@/lib/iap";

const PLAN_LABEL: Record<string, string> = {
  free_trial: "Free Trial",
  monthly: "Monthly Plan",
  annual: "Annual Plan",
  legacy_free: "Free (Legacy)",
};

/** Subscription status + the in-app purchase surface
 *  (docs/apple-iap-plan.md; Part 2 G4 made Android purchasable too):
 *  - Purchasable users on BOTH platforms get the "Choose Your Plan"
 *    PlanPicker card (ALSO how store review finds the IAP — fresh review
 *    accounts sit on the free trial and never hit the Paywall).
 *  - Store-billed rows get their store's manage affordance: Apple → "Manage
 *    in App Store", Google → "Manage in Google Play" (the in-app cancel path
 *    Play policy REQUIRES once Play Billing ships — never remove it).
 *  - Web-billed (Paddle) rows: iOS keeps the makeitcompound.com management
 *    copy; ANDROID stays Netflix-style read-only with NO website mention
 *    (Play anti-steering, G0 2026-07-22) — never reintroduce a URL into an
 *    Android-visible string here.
 *
 *  Also hosts the read-only ClientInvoicesCard (coach-issued bills — the
 *  `coach_invoice` notification's /app/settings/billing actionUrl routes
 *  here). Those are the coach's own out-of-band bills, not our subscription:
 *  their Pay link opens the coach's external payment page. */
export default function SubscriptionSettingsScreen() {
  const { subscription, sponsorship, householdCovered, planTier, refetch } = useCurrentUser();

  const appleBilled  = subscription?.billingProvider === "apple"  && subscription.status !== "cancelled";
  const googleBilled = subscription?.billingProvider === "google" && subscription.status !== "cancelled";
  // Deep link into Play's subscription center for OUR product (policy-required
  // in-app cancel path). Product id follows the tier (base/plus).
  const playManageUrl = `https://play.google.com/store/account/subscriptions?sku=${planTier === "plus" ? "plus" : "base"}&package=com.makeitcompound.app`;
  // "Choose your plan" — the organic conversion surface AND how store review
  // finds the IAP (fresh review accounts sit on the free trial and never hit
  // the Paywall). Hidden for covered/paying users.
  const showPlans = canPurchaseSubscription({ subscription, sponsorship, householdCovered });

  const statusBadge = (status: string): "success" | "warning" | "danger" | "default" => {
    if (status === "active" || status === "trialing") return "success";
    if (status === "past_due") return "danger";
    if (status === "paused") return "warning";
    return "default";
  };

  return (
    <Screen>
      <Header title="Subscription" />
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
        {sponsorship?.covering && (
          <Card style={{ marginBottom: 12 }}>
            <View className="flex-row items-center justify-between">
              <Text className="font-sans text-base font-semibold text-foreground">
                Covered by Your Coach
              </Text>
              <Badge label="Active" variant="success" />
            </View>
            <Text className="mt-2 font-sans text-sm text-muted-foreground">
              {sponsorship.coachName ?? "Your coach"} sponsors your Compound
              subscription — there&apos;s nothing to pay here. If the sponsorship
              ever ends, you keep access for 14 days and can subscribe any time.
            </Text>
          </Card>
        )}
        <Card>
          {subscription ? (
            <>
              <View className="flex-row items-center justify-between">
                <View className="flex-row items-center gap-2">
                  <Text className="font-sans text-lg font-semibold text-foreground">
                    {PLAN_LABEL[subscription.plan] ?? subscription.plan}
                  </Text>
                  <Badge label={planTier === "plus" ? "Plus" : "Base"} variant={planTier === "plus" ? "warning" : "default"} />
                </View>
                <Badge label={subscription.status} variant={statusBadge(subscription.status)} />
              </View>
              {subscription.trialEndsAt ? (
                <Text className="mt-2 font-sans text-sm text-muted-foreground">
                  Trial ends {formatDate(subscription.trialEndsAt)}
                </Text>
              ) : null}
              {subscription.currentPeriodEndsAt ? (
                <Text className="mt-1 font-sans text-sm text-muted-foreground">
                  Renews {formatDate(subscription.currentPeriodEndsAt)}
                </Text>
              ) : null}
            </>
          ) : (
            <Text className="font-sans text-sm text-muted-foreground">
              No subscription on file.
            </Text>
          )}
          {appleBilled ? (
            <>
              <Text className="mt-4 font-sans text-sm text-muted-foreground">
                Your subscription is billed through the App Store. Change your
                plan, update your payment method, or cancel there — changes
                show up here automatically.
              </Text>
              <View className="mt-3">
                <Button
                  variant="secondary"
                  onPress={() => void Linking.openURL("https://apps.apple.com/account/subscriptions")}
                >
                  Manage in App Store
                </Button>
              </View>
            </>
          ) : googleBilled ? (
            <>
              <Text className="mt-4 font-sans text-sm text-muted-foreground">
                Your subscription is billed through Google Play. Change your
                plan, update your payment method, or cancel there — changes
                show up here automatically.
              </Text>
              <View className="mt-3">
                <Button
                  variant="secondary"
                  onPress={() => void Linking.openURL(playManageUrl)}
                >
                  Manage in Google Play
                </Button>
              </View>
            </>
          ) : showPlans ? null : Platform.OS === "android" ? (
            // Web-billed (Paddle) on Android: read-only, NO website mention
            // (Play anti-steering, G0) — never reintroduce a URL here.
            <Text className="mt-4 font-sans text-sm text-muted-foreground">
              Compound subscriptions can&apos;t be managed in the app.
            </Text>
          ) : (
            <>
              <Text className="mt-4 font-sans text-sm text-muted-foreground">
                Your plan, payment method, and cancellation are managed on our
                website. Sign in at the address below to make changes.
              </Text>
              <Text className="mt-2 font-sans text-base font-semibold text-foreground">
                makeitcompound.com
              </Text>
            </>
          )}
        </Card>
        {showPlans && (
          <Card style={{ marginTop: 12 }}>
            <Text className="font-sans text-lg font-semibold text-foreground">
              Choose Your Plan
            </Text>
            <Text className="mb-4 mt-1 font-sans text-sm text-muted-foreground">
              Subscribe right here — your trial data carries straight over.
            </Text>
            <PlanPicker onPurchased={() => void refetch()} />
          </Card>
        )}
        <ClientInvoicesCard />
      </ScrollView>
    </Screen>
  );
}
