import { useCallback, useEffect, useState } from "react";
import { AppState, Linking, Pressable, ScrollView, Switch, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Notifications from "expo-notifications";
import type { NotificationPreferences, NotificationPreferencesPatch } from "@compound/shared";
import { api } from "./../lib/api";
import { queryKeys } from "./../constants/queryKeys";
import { queryClient } from "./../lib/queryClient";
import { messageForError } from "./../lib/errors/messages";
import { registerForPushNotifications } from "./../lib/push";
import { Screen } from "./layout/Screen";
import { Header } from "./layout/Header";
import { Button, ErrorState, Skeleton, useToast } from "./ui";
import { colors } from "./../constants/colors";
import { MIN_TOUCH_TARGET } from "./../constants/spacing";

/** Boolean preference fields surfaced on mobile, grouped to match the
 *  server's real schema (app/api/notifications/preferences) — these are the
 *  same toggles the web settings page drives. */
type BoolPref = Exclude<keyof NotificationPreferences, "nudgeFrequency" | "preferredDay" | "budgetAlertThresholdPct">;

// Non-boolean selectors (web parity — NotificationPrefsPanel).
const NUDGE_OPTIONS: { value: NotificationPreferences["nudgeFrequency"]; label: string }[] = [
  { value: "weekly", label: "Weekly" },
  { value: "biweekly", label: "Every 2 weeks" },
  { value: "off", label: "Off" },
];
const THRESHOLD_OPTIONS: { value: number; label: string }[] = [
  { value: 75, label: "75%" },
  { value: 80, label: "80%" },
  { value: 90, label: "90%" },
  { value: 100, label: "Only over" },
];

const GROUPS: { title: string; items: { key: BoolPref; label: string; hint?: string }[] }[] = [
  {
    title: "Push & In-App",
    items: [
      { key: "inappBudgetAlertsEnabled", label: "Budget Alerts", hint: "When a category nears or passes its envelope" },
      { key: "dailySummaryEnabled", label: "Daily Safe-to-Spend", hint: "Morning heads-up with what's safe to spend today" },
      { key: "weeklyDigestEnabled", label: "Weekly Digest", hint: "Sunday recap of your week with money" },
      { key: "milestonesEnabled", label: "Milestones & Celebrations", hint: "Goals completed or halfway, debts paid off, net-worth milestones" },
      { key: "inappPlaidEnabled", label: "Bank Connection Issues", hint: "Reconnect needed / sync problems" },
      { key: "inappAnomalyEnabled", label: "Unusual Spending", hint: "Push and in-app alert when spending looks unusual" },
      { key: "inappMonthlyReportEnabled", label: "Monthly Report Ready" },
      { key: "nudgesEnabled", label: "Spending Summary Nudges" },
    ],
  },
  {
    title: "Email",
    items: [
      { key: "emailReauthEnabled", label: "Bank Reconnect Needed" },
      { key: "emailBillRemindersEnabled", label: "Bill Reminders" },
      { key: "emailAnomalyEnabled", label: "Unusual Spending", hint: "Email when spending looks unusual" },
      { key: "emailWinsEnabled", label: "Weekly Wins" },
      { key: "emailMonthlyReportEnabled", label: "Monthly Report" },
      { key: "newsletterEnabled", label: "Newsletter" },
      { key: "productUpdatesEnabled", label: "Product Updates" },
    ],
  },
];

/** A labelled row of mutually-exclusive choice chips (RN has no <select>). */
function ChoiceRow<T extends string | number>({
  title,
  hint,
  options,
  selected,
  disabled,
  onSelect,
}: {
  title: string;
  hint?: string;
  options: { value: T; label: string }[];
  selected: T;
  disabled?: boolean;
  onSelect: (value: T) => void;
}) {
  return (
    <View
      className="border-b border-border bg-surface px-4 py-3"
      style={{ opacity: disabled ? 0.5 : 1 }}
    >
      <Text className="font-sans text-base text-foreground">{title}</Text>
      {hint ? <Text className="mb-2 font-sans text-xs text-muted-foreground">{hint}</Text> : null}
      <View className="mt-2 flex-row flex-wrap gap-2">
        {options.map((o) => {
          const active = o.value === selected;
          return (
            <Pressable
              key={String(o.value)}
              accessibilityRole="radio"
              accessibilityState={{ selected: active, disabled }}
              disabled={disabled}
              onPress={() => onSelect(o.value)}
              className="rounded-full border px-3 active:opacity-70"
              style={{
                minHeight: 36,
                justifyContent: "center",
                borderColor: active ? colors.primary : colors.border,
                backgroundColor: active ? colors.primary : colors.surface,
              }}
            >
              <Text
                className="font-sans text-sm font-medium"
                style={{ color: active ? colors.onPrimary : colors.foreground }}
              >
                {o.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/**
 * OS-level push permission status, driven directly by expo-notifications —
 * independent of the server-side toggles below, which only control WHICH
 * notification types the server sends (they're inert if the OS permission
 * itself is off). Re-checks on mount and whenever the app returns to the
 * foreground, so coming back from the OS Settings app reflects immediately.
 * Renders nothing once permission is granted (or before the first check
 * resolves) — this is a status row, not a loading state worth a skeleton.
 */
function PushStatusRow() {
  const [status, setStatus] = useState<Notifications.PermissionStatus | null>(null);

  const checkStatus = useCallback(async () => {
    try {
      const settings = await Notifications.getPermissionsAsync();
      setStatus(settings.status);
    } catch {
      // Leave status as-is — a failed check just skips rendering the row.
    }
  }, []);

  useEffect(() => {
    void checkStatus();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void checkStatus();
    });
    return () => sub.remove();
  }, [checkStatus]);

  if (status === "denied") {
    return (
      <View
        className="mx-4 mt-4 flex-row items-center justify-between rounded-xl px-3 py-2"
        style={{ backgroundColor: colors.warningSurface }}
      >
        <Text className="flex-1 pr-2 font-sans text-sm font-medium" style={{ color: colors.warning }}>
          Push is off at the system level
        </Text>
        <Button variant="secondary" size="sm" onPress={() => void Linking.openSettings()}>
          Open Settings
        </Button>
      </View>
    );
  }

  if (status === "undetermined") {
    return (
      <View className="mx-4 mt-4">
        <Button variant="secondary" size="sm" onPress={() => void registerForPushNotifications()}>
          Enable push notifications
        </Button>
      </View>
    );
  }

  return null;
}

/**
 * Notification-preferences screen body, shared by the consumer
 * ((app)/settings/notifications) and coach ((coach)/settings/notifications)
 * routes — the preference set is per-user, not per-role, so both zones
 * drive the exact same server fields.
 */
export function NotificationPreferencesScreen() {
  const toast = useToast();
  // Email is the lower-frequency, less commonly-adjusted group — collapsed by
  // default so the screen leads with the higher-frequency Push & In-App group.
  const [emailExpanded, setEmailExpanded] = useState(false);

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
      <PushStatusRow />
      <ScrollView contentContainerStyle={{ paddingBottom: 40 }}>
        {GROUPS.map((group) => {
          const isEmailGroup = group.title === "Email";
          const rowsVisible = !isEmailGroup || emailExpanded;
          return (
            <View key={group.title}>
              {isEmailGroup ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: emailExpanded }}
                  onPress={() => setEmailExpanded((v) => !v)}
                  className="mt-5 flex-row items-center justify-between px-4 active:opacity-70"
                  style={{ minHeight: MIN_TOUCH_TARGET }}
                >
                  <Text className="font-sans text-xs font-semibold uppercase text-muted-foreground">
                    {group.title} ({group.items.length})
                  </Text>
                  <Text className="font-sans text-sm text-muted-foreground">
                    {emailExpanded ? "▴" : "▾"}
                  </Text>
                </Pressable>
              ) : (
                <Text className="mb-1 mt-5 px-4 font-sans text-xs font-semibold uppercase text-muted-foreground">
                  {group.title}
                </Text>
              )}
              {rowsVisible
                ? group.items.map((item) => (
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
                  ))
                : null}
            </View>
          );
        })}

        {/* Non-boolean selectors (web parity — nudge cadence + alert threshold) */}
        <Text className="mb-1 mt-5 px-4 font-sans text-xs font-semibold uppercase text-muted-foreground">
          Mid-Month Check-In
        </Text>
        <ChoiceRow
          title="Budget nudge"
          hint="A warm, coach-toned check-in partway through the month."
          options={NUDGE_OPTIONS}
          selected={data.nudgeFrequency}
          onSelect={(v) => update.mutate({ nudgeFrequency: v })}
        />

        <Text className="mb-1 mt-5 px-4 font-sans text-xs font-semibold uppercase text-muted-foreground">
          Budget Alert Threshold
        </Text>
        <ChoiceRow
          title="Warn me when a category reaches"
          hint={
            data.inappBudgetAlertsEnabled
              ? "We'll alert you once per category each month at this point, and again if it goes over."
              : "Turn on “Budget Alerts” above to use this."
          }
          options={THRESHOLD_OPTIONS}
          selected={data.budgetAlertThresholdPct}
          disabled={!data.inappBudgetAlertsEnabled}
          onSelect={(v) => update.mutate({ budgetAlertThresholdPct: v })}
        />

      </ScrollView>
    </Screen>
  );
}
