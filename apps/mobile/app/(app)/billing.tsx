/**
 * Billing — plan picker that opens Stripe Checkout in
 * ASWebAuthenticationSession via expo-web-browser. On the App Store side
 * we rely on the financial-services "Reader app" exemption; never show
 * pricing inside the app to stay compliant.
 *
 * For users already subscribed, this opens the Stripe Customer Portal.
 */

import { StyleSheet, Text, View } from "react-native";
import { Stack, useRouter } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { Button } from "@/components/Button";
import { SkeletonCard } from "@/components/Skeleton";
import { toast } from "@/components/Toast";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { boot, createStripeCheckout, createStripePortal } from "@/api/endpoints";
import { qk } from "@/api/queryClient";

export default function BillingScreen() {
  const router = useRouter();
  const query  = useQuery({ queryKey: qk.boot, queryFn: boot });

  const status   = query.data?.subscription?.status ?? null;
  const onTrial  = status === "trialing";
  const onPaid   = status === "active";
  const onIssue  = status === "past_due";

  const checkoutMut = useMutation({
    mutationFn: (plan: "monthly" | "annual") => createStripeCheckout(plan),
    onSuccess: async (r) => {
      // The URL returned is a Stripe-hosted checkout page; open in
      // system Safari so the App Store reviewer sees us redirecting
      // out (key requirement of the Reader-app pattern).
      const res = await WebBrowser.openAuthSessionAsync(r.url, "compound://");
      if (res.type === "success") router.replace("/(app)");
    },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't start checkout"),
  });

  const portalMut = useMutation({
    mutationFn: () => createStripePortal(),
    onSuccess: async (r) => { await WebBrowser.openAuthSessionAsync(r.url, "compound://"); },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't open portal"),
  });

  if (query.isLoading) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Billing" }} />
        <View style={{ padding: 16 }}><SkeletonCard lines={4} /></View>
      </ScreenContainer>
    );
  }

  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: true, title: "Billing" }} />

      <View style={styles.content}>
        <Card variant="tint" style={styles.statusCard}>
          <Text style={styles.label}>Status</Text>
          <Text style={[typography.h1, { color: onIssue ? colors.state.error : colors.brand.black, marginTop: 4 }]}>
            {onTrial ? "Free trial" :
             onPaid  ? "Active" :
             onIssue ? "Payment past due" :
                       "No subscription"}
          </Text>
          {query.data?.subscription?.trialEndsAt && onTrial ? (
            <Text style={[typography.caption, { color: colors.text.secondary, marginTop: 6 }]}>
              Trial ends {new Date(query.data.subscription.trialEndsAt).toLocaleDateString("en-US", {
                month: "long", day: "numeric",
              })}
            </Text>
          ) : null}
        </Card>

        {onPaid || onIssue ? (
          <Button
            label="Manage billing"
            loading={portalMut.isPending}
            onPress={() => portalMut.mutate()}
            testID="billing-portal"
          />
        ) : (
          <>
            <Button
              label="Continue on monthly"
              loading={checkoutMut.isPending && checkoutMut.variables === "monthly"}
              onPress={() => checkoutMut.mutate("monthly")}
              testID="billing-monthly"
            />
            <Button
              label="Save with annual"
              variant="secondary"
              loading={checkoutMut.isPending && checkoutMut.variables === "annual"}
              onPress={() => checkoutMut.mutate("annual")}
              testID="billing-annual"
            />
          </>
        )}

        <Text style={[typography.caption, styles.disclaimer]}>
          Payments are processed by Stripe. We never store your card details. You can cancel
          anytime — your access continues to the end of the billing period.
        </Text>
      </View>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  content:    { padding: 16, gap: 16 },
  statusCard: { padding: 18 },
  label:      { ...typography.overline, color: colors.text.secondary },
  disclaimer: { ...typography.caption, color: colors.text.muted, marginTop: 16, lineHeight: 18, textAlign: "center" },
});
