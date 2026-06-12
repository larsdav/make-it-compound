import { ScrollView, Switch, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { NotificationPreferences, NotificationPreferencesPatch } from "@compound/shared";
import { api } from "./../lib/api";
import { queryKeys } from "./../constants/queryKeys";
import { queryClient } from "./../lib/queryClient";
import { messageForError } from "./../lib/errors/messages";
import { Screen } from "./layout/Screen";
import { Header } from "./layout/Header";
import { ErrorState, Skeleton, useToast } from "./ui";
import { colors } from "./../constants/colors";
import { MIN_TOUCH_TARGET } from "./../constants/spacing";

/** Boolean preference fields surfaced on mobile, grouped to match the
 *  server's real schema (app/api/notifications/preferences) — these are the
 *  same toggles the web settings page drives. */
type BoolPref = Exclude<keyof NotificationPreferences, "nudgeFrequency" | "preferredDay" | "budgetAlertThresholdPct">;

const GROUPS: { title: string; items: { key: BoolPref; label: string; hint?: string }[] }[] = [
  {
    title: "Push & in-app",
    items: [
      { key: "inappBudgetAlertsEnabled", label: "Budget alerts", hint: "When a category nears or passes its envelope" },
      { key: "weeklyDigestEnabled", label: "Weekly digest", hint: "Sunday recap of your week with money" },
      { key: "inappPlaidEnabled", label: "Bank connection issues", hint: "Reconnect needed / sync problems" },
      { key: "inappAnomalyEnabled", label: "Unusual spending" },
      { key: "inappMonthlyReportEnabled", label: "Monthly report ready" },
      { key: "nudgesEnabled", label: "Spending summary nudges" },
    ],
  },
  {
    title: "Email",
    items: [
      { key: "emailReauthEnabled", label: "Bank reconnect needed" },
      { key: "emailBillRemindersEnabled", label: "Bill reminders" },
      { key: "emailAnomalyEnabled", label: "Unusual spending" },
      { key: "emailWinsEnabled", label: "Weekly wins" },
      { key: "emailMonthlyReportEnabled", label: "Monthly report" },
      { key: "newsletterEnabled", label: "Newsletter" },
      { key: "productUpdatesEnabled", label: "Product updates" },
    ],
  },
];

/**
 * Notification-preferences screen body, shared by the consumer
 * ((app)/settings/notifications) and coach ((coach)/settings/notifications)
 * routes — the preference set is per-user, not per-role, so both zones
 * drive the exact same server fields.
 */
export function NotificationPreferencesScreen() {
  const toast = useToast();

  const prefs = useQuery({
    queryKey: queryKeys.notifications.preferences,
    queryFn: api.notifications.getPreferences,
    staleTime: 5 * 60 * 1000,
  });

  const update = useMutation({
    mutationFn: (patch: NotificationPreferencesPatch) => api.notifications.updatePreferences(patch),
    onMutate: async (patch) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.notifications.preferences });
      const previous = queryClient.getQueryData<NotificationPreferences>(
        queryKeys.notifications.preferences,
      );
      queryClient.setQueryData<NotificationPreferences>(
        queryKeys.notifications.preferences,
        (old) => (old ? { ...old, ...patch } : old),
      );
      return { previous };
    },
    onError: (err, _patch, ctx) => {
      if (ctx?.previous) {
        queryClient.setQueryData(queryKeys.notifications.preferences, ctx.previous);
      }
      toast.show({ message: messageForError(err), variant: "error" });
    },
    onSettled: () =>
      void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.preferences }),
  });

  if (prefs.isLoading) {
    return (
      <Screen>
        <Header title="Notifications" />
        <View className="gap-3 px-4 pt-4">
          {[...Array(8).keys()].map((i) => (
            <Skeleton key={i} width="100%" height={44} borderRadius={10} />
          ))}
        </View>
      </Screen>
    );
  }
  if (prefs.isError || !prefs.data) {
    return (
      <Screen>
        <Header title="Notifications" />
        <ErrorState onRetry={() => void prefs.refetch()} />
      </Screen>
    );
  }

  const data = prefs.data;

  return (
    <Screen>
      <Header title="Notifications" />
      <ScrollView contentContainerStyle={{ paddingBottom: 40 }}>
        {GROUPS.map((group) => (
          <View key={group.title}>
            <Text className="mb-1 mt-5 px-4 font-sans text-xs font-semibold uppercase text-muted-foreground">
              {group.title}
            </Text>
            {group.items.map((item) => (
              <View
                key={item.key}
                className="flex-row items-center justify-between border-b border-border bg-surface px-4"
                style={{ minHeight: MIN_TOUCH_TARGET + 6 }}
              >
                <View className="flex-1 pr-3">
                  <Text className="font-sans text-base text-foreground">{item.label}</Text>
                  {item.hint ? (
                    <Text className="font-sans text-xs text-muted-foreground">{item.hint}</Text>
                  ) : null}
                </View>
                <Switch
                  // `?? true` — optional fields (weeklyDigestEnabled) default
                  // ON, matching the server's opt-out model, when talking to
                  // an older server that doesn't return them yet.
                  value={data[item.key] ?? true}
                  onValueChange={(value) => update.mutate({ [item.key]: value })}
                  trackColor={{ true: colors.primary }}
                />
              </View>
            ))}
          </View>
        ))}
        <Text className="mt-4 px-4 font-sans text-xs text-muted-foreground">
          Pushes pause automatically overnight (10pm–7am in your timezone), except urgent
          security alerts.
        </Text>
      </ScrollView>
    </Screen>
  );
}
