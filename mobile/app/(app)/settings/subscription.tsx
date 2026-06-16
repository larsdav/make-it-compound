import { useState } from "react";
import { ScrollView, Text, View } from "react-native";
import * as WebBrowser from "expo-web-browser";
import { formatDate } from "@compound/shared";
import { api } from "@/lib/api";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { Badge, Button, Card, useToast } from "@/components/ui";

const PLAN_LABEL: Record<string, string> = {
  free_trial: "Free trial",
  monthly: "Monthly plan",
  annual: "Annual plan",
  legacy_free: "Free (legacy)",
};

export default function SubscriptionSettingsScreen() {
  const toast = useToast();
  const { subscription, sponsorship, refetch } = useCurrentUser();
  const [opening, setOpening] = useState(false);
  const [switching, setSwitching] = useState(false);

  const openPortal = async () => {
    setOpening(true);
    try {
      const { url } = await api.billing.portalUrl();
      await WebBrowser.openBrowserAsync(url);
    } catch (err) {
      toast.show({ message: messageForError(err), variant: "error" });
    } finally {
      setOpening(false);
    }
  };

  // In-place plan switch (monthly↔annual). Paddle's portal can't self-serve
  // plan switches, so we drive it through /api/billing/change-plan; the
  // subscription.updated webhook writes the new plan a few seconds later, so we
  // refetch the boot snapshot after a short delay rather than expect it instant.
  const switchPlan = async (target: "monthly" | "annual") => {
    setSwitching(true);
    try {
      await api.billing.changePlan(target);
      toast.show({ message: "Plan change submitted — it'll update shortly.", variant: "success" });
      setTimeout(() => void refetch(), 3000);
    } catch (err) {
      toast.show({ message: messageForError(err), variant: "error" });
    } finally {
      setSwitching(false);
    }
  };

  // Only offer a switch for a real paid plan (monthly/annual) that's live.
  const canSwitch =
    (subscription?.plan === "monthly" || subscription?.plan === "annual") &&
    (subscription?.status === "active" || subscription?.status === "trialing");
  const switchTarget: "monthly" | "annual" = subscription?.plan === "monthly" ? "annual" : "monthly";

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
                Covered by your coach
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
                <Text className="font-sans text-lg font-semibold text-foreground">
                  {PLAN_LABEL[subscription.plan] ?? subscription.plan}
                </Text>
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
              No subscription on file. Start one from the web app at makeitcompound.com.
            </Text>
          )}
          {canSwitch ? (
            <View className="mt-4">
              <Button
                variant="secondary"
                onPress={() => void switchPlan(switchTarget)}
                loading={switching}
                disabled={opening}
              >
                {switchTarget === "annual"
                  ? "Switch to annual · $120/yr (save $24)"
                  : "Switch to monthly · $12/mo"}
              </Button>
            </View>
          ) : null}
          <View className="mt-4">
            <Button onPress={() => void openPortal()} loading={opening} disabled={switching}>
              Manage subscription
            </Button>
          </View>
          <Text className="mt-3 font-sans text-xs text-muted-foreground">
            Payment methods and cancellation are handled securely in your browser.
          </Text>
        </Card>
      </ScrollView>
    </Screen>
  );
}
