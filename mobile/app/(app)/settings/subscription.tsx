import { ScrollView, Text, View } from "react-native";
import { formatDate } from "@compound/shared";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { ClientInvoicesCard } from "@/components/ClientInvoicesCard";
import { Badge, Card } from "@/components/ui";

const PLAN_LABEL: Record<string, string> = {
  free_trial: "Free Trial",
  monthly: "Monthly Plan",
  annual: "Annual Plan",
  legacy_free: "Free (Legacy)",
};

/** Subscription status — READ-ONLY by design (store-safe, 2026-06-24).
 *  Purchasing, switching plans, updating a card, and cancelling all happen on
 *  the web (makeitcompound.com). Apple App Review 3.1.1/3.1.3 and Google Play
 *  Billing forbid in-app management of (or external links to) a digital
 *  subscription that isn't sold through native IAP, and we have no native IAP.
 *  So this screen shows status only and points the user to the website — it
 *  never opens a checkout/portal or changes the plan from inside the app.
 *
 *  Also hosts the read-only ClientInvoicesCard (coach-issued bills — the
 *  `coach_invoice` notification's /app/settings/billing actionUrl routes
 *  here). Those are the coach's own out-of-band bills, not our subscription:
 *  their Pay link opens the coach's external payment page. */
export default function SubscriptionSettingsScreen() {
  const { subscription, sponsorship, planTier } = useCurrentUser();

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
          <Text className="mt-4 font-sans text-sm text-muted-foreground">
            Your plan, payment method, and cancellation are managed on our
            website. Sign in at the address below to make changes.
          </Text>
          <Text className="mt-2 font-sans text-base font-semibold text-foreground">
            makeitcompound.com
          </Text>
        </Card>
        <ClientInvoicesCard />
      </ScrollView>
    </Screen>
  );
}
