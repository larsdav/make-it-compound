/**
 * Notification preferences. Toggles cadence, win emails, monthly report.
 */

import { ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { Stack } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { ErrorView } from "@/components/ErrorView";
import { SkeletonCard } from "@/components/Skeleton";
import { toast } from "@/components/Toast";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { getNotificationPreferences, updateNotificationPreferences } from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import type { NotificationPreferences } from "@/api/types";
import { successHaptic } from "@/util/haptics";

export default function NotificationPrefsScreen() {
  const qc    = useQueryClient();
  const query = useQuery({
    queryKey: qk.notificationPrefs,
    queryFn:  getNotificationPreferences,
  });

  const mut = useMutation({
    mutationFn: (patch: Partial<NotificationPreferences>) => updateNotificationPreferences(patch),
    onSuccess: () => {
      successHaptic();
      qc.invalidateQueries({ queryKey: qk.notificationPrefs });
    },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't save"),
  });

  if (query.isError) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Notifications" }} />
        <View style={{ padding: 16 }}>
          <ErrorView message={query.error?.message ?? "Couldn't load"} onRetry={() => query.refetch()} />
        </View>
      </ScreenContainer>
    );
  }

  if (query.isLoading || !query.data) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Notifications" }} />
        <View style={{ padding: 16 }}><SkeletonCard lines={4} /></View>
      </ScreenContainer>
    );
  }

  const p = query.data;

  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: true, title: "Notifications" }} />
      <ScrollView contentContainerStyle={styles.content}>
        <Card style={styles.card}>
          <ToggleRow
            label="Weekly nudges"
            description="Tap-friendly reminders to check budgets + safe-to-spend."
            value={p.nudgesEnabled}
            onChange={(v) => mut.mutate({ nudgesEnabled: v })}
            testID="prefs-nudges"
          />
          <Divider />
          <ToggleRow
            label="Win emails"
            description="When you hit a goal or close out a great week."
            value={p.emailWinsEnabled}
            onChange={(v) => mut.mutate({ emailWinsEnabled: v })}
            testID="prefs-wins"
          />
          <Divider />
          <ToggleRow
            label="Monthly report email"
            description="A summary on the 1st of every month."
            value={p.emailMonthlyReportEnabled}
            onChange={(v) => mut.mutate({ emailMonthlyReportEnabled: v })}
            testID="prefs-monthly"
          />
        </Card>

        <Text style={[typography.caption, styles.footer]}>
          Push notifications are configured under Settings → Security & lock on the device. Server-side
          delivery follows the toggles above plus the global push flag.
        </Text>
      </ScrollView>
    </ScreenContainer>
  );
}

function ToggleRow({ label, description, value, onChange, testID }: {
  label: string; description: string; value: boolean; onChange: (v: boolean) => void; testID?: string;
}) {
  return (
    <View style={styles.row}>
      <View style={{ flex: 1 }}>
        <Text style={[typography.bodyEmphasised, { color: colors.text.primary }]}>{label}</Text>
        <Text style={[typography.caption, { color: colors.text.secondary, marginTop: 2 }]}>{description}</Text>
      </View>
      <Switch
        testID={testID}
        value={value}
        onValueChange={onChange}
        trackColor={{ false: colors.surface.divider, true: colors.brand.green }}
      />
    </View>
  );
}

function Divider() { return <View style={styles.divider} />; }

const styles = StyleSheet.create({
  content: { padding: 16, gap: 16 },
  card:    { padding: 0 },
  row:     { padding: 16, flexDirection: "row", alignItems: "center", gap: 12 },
  divider: { height: 1, backgroundColor: colors.surface.divider, marginLeft: 16 },
  footer:  { color: colors.text.muted },
});
