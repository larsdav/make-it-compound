import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useMutation } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatCurrency, formatDate } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import {
  BottomSheet,
  Button,
  CurrencyInput,
  DateField,
  Input,
  useToast,
} from "@/components/ui";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

/** Base planned-event rows from the forecast payload (NOT the per-week
 *  expanded occurrences — those carry synthetic `id#N` ids that can't be
 *  deleted directly). */
export interface PlannedEventRow {
  id: string;
  kind: "expense" | "income";
  label: string;
  amountCents: number;
  occursOn: string;
  recurrence: "none" | "monthly";
}

function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * "Plan an Event" sheet — the mobile mirror of the web forecast page's
 * PlanEventModal (one-off/monthly cash events the projection should carry:
 * vet bill, tax refund, …). Create + delete ride the REST mirrors
 * POST/DELETE /api/forecast/planned-events; the forecast query refetches on
 * success so the weeks re-render with the event folded in.
 */
export function PlannedEventSheet({
  isOpen,
  onClose,
  events,
}: {
  isOpen: boolean;
  onClose: () => void;
  events: PlannedEventRow[];
}) {
  const toast = useToast();

  // The forecast payload expands monthly events into one row per in-window
  // occurrence (suffix-stripped, so they share the base id) — collapse to one
  // manage-list row per event. First occurrence wins (the soonest date).
  const uniqueEvents = events.filter(
    (ev, i) => events.findIndex((e) => e.id === ev.id) === i,
  );

  const [kind, setKind] = useState<"expense" | "income">("expense");
  const [label, setLabel] = useState("");
  const [amountCents, setAmountCents] = useState<number | null>(null);
  const [occursOn, setOccursOn] = useState<Date>(new Date());
  const [recurrence, setRecurrence] = useState<"none" | "monthly">("none");

  const create = useMutation({
    mutationFn: () =>
      api.forecast.createPlannedEvent({
        kind,
        label: label.trim(),
        amountCents: amountCents ?? 0,
        occursOn: isoDate(occursOn),
        recurrence,
      }),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      toast.show({ message: "Added to your forecast.", variant: "success" });
      setLabel("");
      setAmountCents(null);
      setRecurrence("none");
      void queryClient.invalidateQueries({ queryKey: queryKeys.forecast });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.forecast.deletePlannedEvent(id),
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      toast.show({ message: "Removed.", variant: "success" });
      void queryClient.invalidateQueries({ queryKey: queryKeys.forecast });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  return (
    <BottomSheet isOpen={isOpen} onClose={onClose} snapPoints={[0.75, 0.95]}>
      <ScrollView className="flex-1 px-4" keyboardShouldPersistTaps="handled">
        <Text className="mb-3 font-sans text-lg font-semibold text-foreground">Plan an Event</Text>

        <View className="flex-row gap-2">
          <KindChip label="Expense" active={kind === "expense"} onPress={() => setKind("expense")} />
          <KindChip label="Income" active={kind === "income"} onPress={() => setKind("income")} />
        </View>

        <View className="mt-3">
          <Input
            label="What"
            value={label}
            onChangeText={setLabel}
            placeholder={kind === "expense" ? "Vet bill, car repair…" : "Tax refund, bonus…"}
            maxLength={80}
          />
        </View>

        <View className="mt-3">
          <CurrencyInput label="Amount" valueCents={amountCents} onChangeCents={setAmountCents} />
        </View>

        <View className="mt-3">
          <DateField label="Date" value={occursOn} onChange={setOccursOn} />
        </View>

        <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">Repeat</Text>
        <View className="flex-row gap-2">
          <KindChip label="One-time" active={recurrence === "none"} onPress={() => setRecurrence("none")} />
          <KindChip label="Monthly" active={recurrence === "monthly"} onPress={() => setRecurrence("monthly")} />
        </View>

        <View className="mt-5">
          <Button
            onPress={() => create.mutate()}
            loading={create.isPending}
            disabled={label.trim().length === 0 || !amountCents || amountCents <= 0}
          >
            Add to forecast
          </Button>
        </View>

        {uniqueEvents.length > 0 ? (
          <View className="mt-6 pb-8">
            <Text className="mb-2 font-sans text-sm font-semibold text-foreground">
              Your planned events
            </Text>
            {uniqueEvents.map((ev) => (
              <View
                key={ev.id}
                className="mb-2 flex-row items-center rounded-xl px-3 py-2"
                style={{ backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}
              >
                <View className="flex-1 pr-2">
                  <Text className="font-sans text-sm text-foreground" numberOfLines={1}>
                    {ev.label}
                  </Text>
                  <Text className="mt-0.5 font-sans text-xs text-muted-foreground">
                    {ev.kind === "income" ? "+" : "−"}
                    {formatCurrency(ev.amountCents, { compact: true })} · {formatDate(ev.occursOn, "short")}
                    {ev.recurrence === "monthly" ? " · monthly" : ""}
                  </Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Remove planned event ${ev.label}`}
                  onPress={() => remove.mutate(ev.id)}
                  disabled={remove.isPending}
                  className="items-center justify-center active:opacity-70"
                  style={{ minWidth: MIN_TOUCH_TARGET, minHeight: MIN_TOUCH_TARGET }}
                >
                  <Text className="font-sans text-base text-muted-foreground">✕</Text>
                </Pressable>
              </View>
            ))}
          </View>
        ) : (
          <View className="pb-8" />
        )}
      </ScrollView>
    </BottomSheet>
  );
}

function KindChip({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      className="items-center justify-center rounded-full px-4"
      style={{
        minHeight: MIN_TOUCH_TARGET - 8,
        backgroundColor: active ? colors.primary : colors.surface,
        borderWidth: 1,
        borderColor: active ? colors.primary : colors.border,
      }}
    >
      <Text
        className="font-sans text-sm font-medium"
        style={{ color: active ? colors.onPrimary : colors.foreground }}
      >
        {label}
      </Text>
    </Pressable>
  );
}
