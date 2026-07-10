import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as SecureStore from "expo-secure-store";
import * as Haptics from "expo-haptics";
import { formatDate } from "@compound/shared";
import { api } from "../lib/api";
import { queryKeys } from "../constants/queryKeys";
import { queryClient } from "../lib/queryClient";
import { messageForError } from "../lib/errors/messages";
import { Button, Card, CurrencyDisplay, useToast } from "./ui";
import { colors } from "../constants/colors";
import { MIN_TOUCH_TARGET } from "../constants/spacing";

/**
 * Stable per-week dismissal anchor: the Monday (local time) of the current
 * week, as YYYY-MM-DD. Mirrors the web RoundupCard's currentWeekKey() —
 * deliberately NOT the API's windowStart, which is the earliest transaction
 * date in the rolling 7-day window and drifts day to day as old
 * transactions age out, which would un-hide the card mid-week.
 */
function currentWeekKey(): string {
  const d = new Date();
  const day = d.getDay(); // 0=Sun … 6=Sat
  const diffToMonday = (day + 6) % 7; // days since the most recent Monday
  d.setDate(d.getDate() - diffToMonday);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}

/**
 * Per-week SecureStore dismissal flag — shared by the card's own render gate
 * and useRoundupVisible's dashboard-facing check, so both agree on whether
 * this week's round-up has already been applied/dismissed.
 */
function useRoundupDismissal() {
  const dismissKey = `roundup_dismissed_${currentWeekKey()}`;
  const [dismissedThisWeek, setDismissedThisWeek] = useState(false);
  const [dismissLoaded, setDismissLoaded] = useState(false);

  useEffect(() => {
    void SecureStore.getItemAsync(dismissKey).then((v) => {
      setDismissedThisWeek(v === "1");
      setDismissLoaded(true);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dismissKey]);

  return { dismissKey, dismissedThisWeek, setDismissedThisWeek, dismissLoaded };
}

/**
 * Whether RoundupCard would render anything right now — mirrors
 * useWeeklyPulseVisible's pattern (WeeklyPulse.tsx) so the dashboard's "For
 * you" carousel can decide whether to reserve a slide without duplicating
 * the show/hide logic. Unlike a bare preview query, this also folds in the
 * per-week SecureStore dismissal flag — invisible to the parent otherwise —
 * so a dismissed round-up never reserves a slide that renders empty.
 */
export function useRoundupVisible(): boolean {
  const roundup = useQuery({
    queryKey: queryKeys.roundup,
    queryFn: api.roundup.get,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
  const { dismissedThisWeek, dismissLoaded } = useRoundupDismissal();

  if (!dismissLoaded || dismissedThisWeek) return false;
  const data = roundup.data;
  return Boolean(data && data.totalCents > 0 && data.eligibleGoals.length > 0);
}

/**
 * "If you'd rounded up every purchase this week…" gamified-saving nudge —
 * mobile mirror of the web dashboard's RoundupCard (components/app/RoundupCard.tsx).
 * No bank money moves; applying just records a goal contribution through the
 * same endpoint the goal detail screen's "Add money" sheet uses. Once
 * applied, the card hides itself (SecureStore, keyed by the current week)
 * until the following week. Sized by its parent (the dashboard's "For you"
 * carousel slide) — carries no outer margin/padding of its own.
 */
export function RoundupCard() {
  const toast = useToast();
  const [selectedGoalId, setSelectedGoalId] = useState<string | null>(null);
  const { dismissKey, dismissedThisWeek, setDismissedThisWeek, dismissLoaded } =
    useRoundupDismissal();

  const roundup = useQuery({
    queryKey: queryKeys.roundup,
    queryFn: api.roundup.get,
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

  const data = roundup.data;
  const goals = data?.eligibleGoals ?? [];

  // Default the selection to the first eligible goal once data lands.
  useEffect(() => {
    if (selectedGoalId) return;
    const first = goals[0];
    if (first) setSelectedGoalId(first.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goals.length]);

  const addToGoal = useMutation({
    mutationFn: (goalId: string) =>
      api.goals.contribute(goalId, { amount: data?.totalCents ?? 0, note: "Weekly round-up" }),
    onSuccess: async (_res, goalId) => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setDismissedThisWeek(true);
      void SecureStore.setItemAsync(dismissKey, "1");
      const goalName = goals.find((g) => g.id === goalId)?.name ?? "your goal";
      toast.show({ message: `Added to ${goalName}. 🎉`, variant: "success" });
      await queryClient.invalidateQueries({ queryKey: queryKeys.goals.all });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  if (!dismissLoaded || dismissedThisWeek) return null;
  if (!data || data.totalCents <= 0 || goals.length === 0) return null;

  const windowLabel = data.windowStart ? formatDate(data.windowStart, "short") : null;
  const purchaseWord = data.txnCount === 1 ? "purchase" : "purchases";

  return (
    <Card>
      <Text
        className="font-sans text-xs font-bold uppercase tracking-widest"
        style={{ color: colors.warning }}
      >
        ✨ Round-up this week
      </Text>
      <View className="mt-1.5">
        <CurrencyDisplay amountCents={data.totalCents} size="lg" />
      </View>
      <Text className="mt-1 font-sans text-xs text-muted-foreground">
        {data.txnCount} {purchaseWord} rounded up to the next dollar
        {windowLabel ? ` since ${windowLabel}` : ""}.
      </Text>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        className="mt-3"
        contentContainerStyle={{ gap: 8 }}
      >
        {goals.map((g) => {
          const selected = g.id === selectedGoalId;
          return (
            <Pressable
              key={g.id}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={`Put the round-up toward ${g.name}`}
              onPress={() => setSelectedGoalId(g.id)}
              className="flex-row items-center gap-1.5 rounded-full border px-3 active:opacity-70"
              style={{
                minHeight: MIN_TOUCH_TARGET - 6,
                borderColor: selected ? colors.primary : colors.border,
                backgroundColor: selected ? colors.muted : colors.surface,
              }}
            >
              <Text>{g.emoji ?? "🎯"}</Text>
              <Text
                className="font-sans text-sm font-medium"
                style={{ color: selected ? colors.primary : colors.foreground }}
                numberOfLines={1}
              >
                {g.name}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      <View className="mt-3 self-start">
        <Button
          size="sm"
          loading={addToGoal.isPending}
          disabled={!selectedGoalId}
          onPress={() => selectedGoalId && addToGoal.mutate(selectedGoalId)}
        >
          Add to goal
        </Button>
      </View>
    </Card>
  );
}
