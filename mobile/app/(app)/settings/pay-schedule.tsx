import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { parseApiDate } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { ActionSheet, Button, Card, CurrencyInput, DateField, ErrorState, useToast } from "@/components/ui";
import { FormSkeleton } from "@/components/skeletons";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

const FREQUENCIES = [
  { value: "weekly", label: "Weekly" },
  { value: "biweekly", label: "Every Two Weeks" },
  { value: "semimonthly", label: "Twice a Month" },
  { value: "monthly", label: "Monthly" },
] as const;

type Frequency = (typeof FREQUENCIES)[number]["value"];

function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export default function PayScheduleScreen() {
  const toast = useToast();
  const [frequency, setFrequency] = useState<Frequency>("biweekly");
  const [anchorDate, setAnchorDate] = useState<Date>(new Date());
  const [amountCents, setAmountCents] = useState<number | null>(null);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [seeded, setSeeded] = useState(false);

  const schedule = useQuery({
    queryKey: queryKeys.paySchedule,
    queryFn: api.paySchedule.get,
    staleTime: 10 * 60 * 1000,
  });

  // Seed the form once from the stored schedule.
  useEffect(() => {
    if (seeded || !schedule.data) return;
    setSeeded(true);
    const s = schedule.data.schedule;
    if (!s) return;
    setFrequency(s.frequency);
    // anchorDate is a wire "YYYY-MM-DD" — parse as LOCAL (never new Date(str),
    // which is UTC midnight and shows/re-saves the payday a day early in US
    // zones, misaligning the budget's expected-income pay periods).
    setAnchorDate(parseApiDate(s.anchorDate));
    setAmountCents(s.amountCents);
  }, [schedule.data, seeded]);

  const save = useMutation({
    mutationFn: () =>
      api.paySchedule.put({
        frequency,
        anchorDate: isoDate(anchorDate),
        amountCents: amountCents,
      }),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      toast.show({ message: "Pay schedule saved.", variant: "success" });
      void queryClient.invalidateQueries({ queryKey: queryKeys.paySchedule });
      // Expected income feeds the budget header — refresh it.
      void queryClient.invalidateQueries({ queryKey: queryKeys.budget.all });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const remove = useMutation({
    mutationFn: api.paySchedule.remove,
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setAmountCents(null);
      setSeeded(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.paySchedule });
      void queryClient.invalidateQueries({ queryKey: queryKeys.budget.all });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  if (schedule.isLoading) {
    return (
      <Screen>
        <Header title="Pay Schedule" />
        <FormSkeleton label="Loading pay schedule" fields={3} />
      </Screen>
    );
  }
  if (schedule.isError) {
    return (
      <Screen>
        <Header title="Pay Schedule" />
        <ErrorState onRetry={() => void schedule.refetch()} />
      </Screen>
    );
  }

  const hasSchedule = Boolean(schedule.data?.schedule);

  return (
    <Screen>
      <Header title="Pay Schedule" />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32 }} keyboardShouldPersistTaps="handled">
        <Card>
          <Text className="font-sans text-sm text-muted-foreground">
            Tell Compound when you get paid and the budget can plan against expected income for
            the month — not just what&apos;s already landed.
          </Text>
        </Card>

        <Text className="mb-1 mt-5 font-sans text-sm font-medium text-foreground">How often</Text>
        <View className="gap-2">
          {FREQUENCIES.map((f) => (
            <Pressable
              key={f.value}
              accessibilityRole="button"
              accessibilityState={{ selected: frequency === f.value }}
              onPress={() => setFrequency(f.value)}
              className="flex-row items-center justify-between rounded-xl border px-3 active:opacity-70"
              style={{
                minHeight: MIN_TOUCH_TARGET,
                borderColor: frequency === f.value ? colors.primary : colors.border,
                backgroundColor: frequency === f.value ? colors.muted : colors.surface,
              }}
            >
              <Text className="font-sans text-sm font-medium text-foreground">{f.label}</Text>
              {frequency === f.value ? (
                <Text className="font-sans text-base text-primary">✓</Text>
              ) : null}
            </Pressable>
          ))}
        </View>

        <View className="mt-5">
          <DateField
            label="Most Recent Payday"
            value={anchorDate}
            maximumDate={new Date()}
            onChange={setAnchorDate}
          />
        </View>

        <View className="mt-5">
          <CurrencyInput
            label="Typical Paycheck (optional)"
            valueCents={amountCents}
            onChangeCents={setAmountCents}
          />
        </View>

        <View className="mt-6 gap-3">
          <Button onPress={() => save.mutate()} loading={save.isPending}>
            Save pay schedule
          </Button>
          {hasSchedule ? (
            <Button variant="ghost" onPress={() => setRemoveOpen(true)}>
              Remove pay schedule
            </Button>
          ) : null}
        </View>
      </ScrollView>

      <ActionSheet
        isOpen={removeOpen}
        onClose={() => setRemoveOpen(false)}
        title="Remove your pay schedule? The budget goes back to landed-income-only planning."
        actions={[
          {
            label: "Remove",
            variant: "danger",
            onPress: () => {
              setRemoveOpen(false);
              remove.mutate();
            },
          },
        ]}
      />
    </Screen>
  );
}
