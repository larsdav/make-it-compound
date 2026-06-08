/**
 * "More" tab — hub linking to everything that doesn't fit in the bottom
 * tabs. Mirrors common mobile patterns (Mint, YNAB, etc.): primary
 * actions live in tabs, secondary lives here.
 */

import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { Stack, useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { ListRow } from "@/components/ListRow";
import { toast } from "@/components/Toast";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { boot, exportTransactionsCsv } from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import { shareTextAsFile } from "@/util/exportShare";

export default function MoreScreen() {
  const router = useRouter();
  const query  = useQuery({ queryKey: qk.boot, queryFn: boot });
  const [exporting, setExporting] = useState(false);

  async function exportCsv() {
    if (exporting) return;
    setExporting(true);
    try {
      const now = new Date();
      const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
      const csv = await exportTransactionsCsv({ month });
      await shareTextAsFile(csv, `compound-${month}.csv`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't export");
    } finally {
      setExporting(false);
    }
  }

  const unread = query.data?.unreadCount ?? 0;

  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: true, title: "More" }} />
      <ScrollView contentContainerStyle={styles.content}>
        <Card style={styles.card}>
          <ListRow
            icon="wallet-outline"
            title="Accounts"
            subtitle="Bank connections, manual accounts"
            onPress={() => router.push("/(app)/accounts")}
            chevron
            testID="more-accounts"
          />
          <ListRow
            icon="card-outline"
            title="Debts"
            subtitle="Credit cards, loans, payoff plan"
            onPress={() => router.push("/(app)/debts")}
            chevron
            divider
            testID="more-debts"
          />
          <ListRow
            icon="repeat-outline"
            title="Subscriptions"
            subtitle="Recurring charges & price hikes"
            onPress={() => router.push("/(app)/recurring")}
            chevron
            divider
            testID="more-recurring"
          />
        </Card>

        <Card style={styles.card}>
          <ListRow
            icon="bulb-outline"
            title="Insights"
            subtitle="Weekly spending summary"
            onPress={() => router.push("/(app)/insights")}
            chevron
            testID="more-insights"
          />
          <ListRow
            icon="document-text-outline"
            title="Monthly Reports"
            subtitle="Your month in numbers, with PDF"
            onPress={() => router.push("/(app)/reports")}
            chevron
            divider
            testID="more-reports"
          />
          <ListRow
            icon="receipt-outline"
            title="Taxes"
            subtitle="Deductible spend by category"
            onPress={() => router.push("/(app)/taxes")}
            chevron
            divider
            testID="more-taxes"
          />
          <ListRow
            icon="notifications-outline"
            title="Notifications"
            subtitle={unread > 0 ? `${unread} unread` : undefined}
            onPress={() => router.push("/(app)/notifications")}
            chevron
            divider
            testID="more-notifications"
            right={unread > 0 ? <View style={styles.badge}><Text style={styles.badgeText}>{unread}</Text></View> : undefined}
          />
        </Card>

        <Card style={styles.card}>
          <ListRow
            icon="chatbubbles-outline"
            title="Coach Messages"
            subtitle="Chat with your coach"
            onPress={() => router.push("/(app)/coach-messages")}
            chevron
            testID="more-coach-messages"
          />
        </Card>

        <Card style={styles.card}>
          <ListRow
            icon="download-outline"
            title="Export Transactions (This Month)"
            subtitle={exporting ? "Preparing CSV…" : "Share or save a CSV"}
            onPress={exportCsv}
            chevron
            testID="more-export"
          />
        </Card>

        <Card style={styles.card}>
          <ListRow
            icon="settings-outline"
            title="Settings"
            subtitle="Profile, security, preferences"
            onPress={() => router.push("/(app)/settings")}
            chevron
            testID="more-settings"
          />
        </Card>

        <Text style={[typography.caption, styles.footer]}>
          Signed in as {query.data?.user?.email ?? "…"}
        </Text>
      </ScrollView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  content:   { paddingVertical: 16, gap: 16 },
  card:      { padding: 0 },
  footer:    { color: colors.text.muted, textAlign: "center", marginTop: 24, marginBottom: 24 },
  badge:     {
    minWidth: 22, paddingHorizontal: 6, height: 22, borderRadius: 11,
    backgroundColor: colors.state.error, alignItems: "center", justifyContent: "center",
  },
  badgeText: { color: colors.text.inverse, fontWeight: "700", fontSize: 12 },
});
