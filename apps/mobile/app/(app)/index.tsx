/**
 * Dashboard — currently a thin shell that surfaces what the boot
 * response gives us: greeting, unread badge, subscription status, and
 * a couple of placeholder net-worth/safe-to-spend cards.
 *
 * Backed by /api/mobile/boot for a single round-trip. The boot data is
 * intentionally not cached client-side yet — we'll add SWR-style hooks
 * once the screen has more interactive surfaces.
 */

import { useCallback, useEffect, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { ErrorView } from "@/components/ErrorView";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { boot } from "@/api/endpoints";
import type { BootResponse } from "@/api/types";

export default function DashboardScreen() {
  const [data,    setData]    = useState<BootResponse | null>(null);
  const [error,   setError]   = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await boot();
      setData(res);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Couldn't load your dashboard.";
      setError(msg);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  if (error) {
    return (
      <ScreenContainer>
        <View style={styles.errorWrap}>
          <ErrorView message={error} onRetry={() => void load()} />
        </View>
      </ScreenContainer>
    );
  }

  const greeting = greet(data?.profile?.fullName);

  return (
    <ScreenContainer>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={colors.brand.green}
          />
        }
      >
        <Text style={[typography.h1, styles.greeting]}>{greeting}</Text>

        {data?.unreadCount && data.unreadCount > 0 ? (
          <Card style={styles.unreadCard}>
            <Text style={[typography.bodyEmphasised, { color: colors.brand.green }]}>
              {data.unreadCount} {data.unreadCount === 1 ? "notification" : "notifications"}
            </Text>
            <Text style={[typography.caption, { color: colors.text.secondary, marginTop: 4 }]}>
              Tap the bell to review.
            </Text>
          </Card>
        ) : null}

        <Card style={styles.card}>
          <Text style={[typography.caption, styles.cardLabel]}>Plan</Text>
          <Text style={[typography.h2, styles.cardValue]}>
            {planLabel(data?.subscription?.plan, data?.subscription?.status)}
          </Text>
          {data?.subscription?.trialEndsAt ? (
            <Text style={[typography.caption, { color: colors.text.secondary, marginTop: 6 }]}>
              Trial ends {new Date(data.subscription.trialEndsAt).toLocaleDateString("en-US", {
                month: "long", day: "numeric",
              })}
            </Text>
          ) : null}
        </Card>

        <Card style={styles.card}>
          <Text style={[typography.caption, styles.cardLabel]}>Coming next</Text>
          <Text style={[typography.body, { color: colors.text.secondary, marginTop: 6 }]}>
            Safe-to-spend, recent transactions, and goal progress will appear
            here once the dashboard widget endpoints land.
          </Text>
        </Card>
      </ScrollView>
    </ScreenContainer>
  );
}

function greet(name?: string | null): string {
  const hour = new Date().getHours();
  const period =
    hour < 12 ? "Good morning" :
    hour < 18 ? "Good afternoon" :
                "Good evening";
  if (!name) return period + ".";
  return `${period}, ${name.split(" ")[0]}.`;
}

type Plan   = NonNullable<BootResponse["subscription"]>["plan"];
type Status = NonNullable<BootResponse["subscription"]>["status"];

function planLabel(plan: Plan | undefined, status: Status | undefined): string {
  if (!plan) return "—";
  if (status === "trialing") return "Free trial";
  if (plan === "monthly")    return "Monthly";
  if (plan === "annual")     return "Annual";
  if (plan === "legacy_free") return "Free";
  return plan;
}

const styles = StyleSheet.create({
  content:    { paddingVertical: 16, gap: 16 },
  greeting:   { color: colors.brand.green },
  unreadCard: { padding: 16, backgroundColor: colors.brand.greenLight, borderColor: colors.brand.greenLight },
  card:       { padding: 16 },
  cardLabel:  { color: colors.text.muted, textTransform: "uppercase", letterSpacing: 1 },
  cardValue:  { color: colors.text.primary, marginTop: 6 },
  errorWrap:  { flex: 1, justifyContent: "center" },
});
