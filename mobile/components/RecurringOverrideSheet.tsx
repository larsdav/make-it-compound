import { Pressable, ScrollView, Text, View } from "react-native";
import { useMutation } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { api } from "../lib/api";
import { queryClient } from "../lib/queryClient";
import { queryKeys } from "../constants/queryKeys";
import { messageForError } from "../lib/errors/messages";
import { BottomSheet, Button, useToast } from "./ui";
import { colors } from "../constants/colors";
import { MIN_TOUCH_TARGET } from "../constants/spacing";

/** Same cadence choices as the web subscriptions page's frequency picker.
 *  "Monthly" clears the pin (auto-detect default = monthly). */
const FREQUENCY_OPTIONS: (
  | { value: string; label: string; days: number }
  | { value: string; label: string; clear: true }
  | { value: string; label: string; months: number }
)[] = [
  { value: "d:7", label: "Weekly", days: 7 },
  { value: "d:14", label: "Biweekly", days: 14 },
  { value: "m:1", label: "Monthly", clear: true },
  { value: "m:2", label: "Every 2 Months", months: 2 },
  { value: "m:3", label: "Quarterly", months: 3 },
  { value: "m:4", label: "Every 4 Months", months: 4 },
  { value: "m:6", label: "Every 6 Months", months: 6 },
  { value: "m:12", label: "Annual", months: 12 },
];

export interface RecurringOverrideSheetProps {
  isOpen: boolean;
  onClose: () => void;
  /** Display merchant string — the server normalizes it to the override key. */
  merchant: string | null;
  /** Current detected/pinned cadence, for highlighting the active option. */
  frequencyMonths?: number;
  frequencyDays?: number | null;
  /** Merchant currently flagged "Possibly cancelled" — shows the snooze
   *  action (mirror of the web `snoozeStaleSubscription` affordance). */
  stale?: boolean;
  /** Called after a successful "this isn't a bill" exclude, so the screen
   *  can offer an inline Undo. */
  onExcluded?: (merchant: string) => void;
}

/** Invalidate every surface the recurring detector feeds. */
function invalidateRecurringQueries() {
  void queryClient.invalidateQueries({ queryKey: queryKeys.bills });
  void queryClient.invalidateQueries({ queryKey: queryKeys.recurring });
  void queryClient.invalidateQueries({ queryKey: queryKeys.forecast });
  void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
}

/**
 * Bottom sheet for one recurring merchant: pin the billing frequency or mark
 * it "not a bill" — the mobile mirror of the web bills/subscriptions
 * override controls (setBillFrequency / markBillNotRecurring).
 */
export function RecurringOverrideSheet({
  isOpen,
  onClose,
  merchant,
  frequencyMonths,
  frequencyDays,
  stale,
  onExcluded,
}: RecurringOverrideSheetProps) {
  const toast = useToast();

  const activeValue =
    frequencyDays && frequencyDays > 0
      ? `d:${frequencyDays}`
      : `m:${frequencyMonths && frequencyMonths > 1 ? frequencyMonths : 1}`;

  const override = useMutation({
    mutationFn: (body: Parameters<typeof api.recurring.setOverride>[0]) =>
      api.recurring.setOverride(body),
    onSuccess: (_data, vars) => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      invalidateRecurringQueries();
      onClose();
      if (vars.op === "exclude") {
        onExcluded?.(vars.merchantKey);
      } else {
        toast.show({ message: "Saved — the list will update in a moment.", variant: "success" });
      }
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const pickFrequency = (value: string) => {
    if (!merchant || override.isPending) return;
    const opt = FREQUENCY_OPTIONS.find((o) => o.value === value);
    if (!opt) return;
    override.mutate({
      merchantKey: merchant,
      op: "set_frequency",
      ...("days" in opt ? { frequencyDays: opt.days } : {}),
      ...("months" in opt ? { frequencyMonths: opt.months } : {}),
    });
  };

  return (
    <BottomSheet isOpen={isOpen && merchant !== null} onClose={onClose} snapPoints={[0.6, 0.9]}>
      <ScrollView className="flex-1 px-4" keyboardShouldPersistTaps="handled">
        <Text className="font-sans text-lg font-semibold text-foreground" numberOfLines={1}>
          {merchant ?? ""}
        </Text>
        <Text className="mb-3 mt-0.5 font-sans text-xs text-muted-foreground">
          Corrections apply everywhere — bills, subscriptions, and the forecast.
        </Text>

        <Text className="mb-1 font-sans text-sm font-medium text-foreground">
          Billing frequency
        </Text>
        {FREQUENCY_OPTIONS.map((opt) => {
          const selected = opt.value === activeValue;
          return (
            <Pressable
              key={opt.value}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              onPress={() => pickFrequency(opt.value)}
              className="flex-row items-center justify-between rounded-xl px-3 active:opacity-70"
              style={{
                minHeight: MIN_TOUCH_TARGET,
                backgroundColor: selected ? colors.muted : "transparent",
                borderWidth: selected ? 1 : 0,
                borderColor: colors.primary,
              }}
            >
              <Text className="font-sans text-sm text-foreground">{opt.label}</Text>
              {selected ? (
                <Text className="font-sans text-sm font-semibold text-primary">✓</Text>
              ) : null}
            </Pressable>
          );
        })}

        {stale ? (
          <View className="mt-5 border-t border-border pt-4">
            <Button
              variant="secondary"
              loading={override.isPending}
              onPress={() => {
                if (merchant) {
                  override.mutate({
                    merchantKey: merchant,
                    op: "snooze_stale",
                    frequencyMonths: frequencyMonths && frequencyMonths >= 1 ? frequencyMonths : 1,
                    ...(frequencyDays && frequencyDays > 0 ? { frequencyDays } : {}),
                  });
                }
              }}
            >
              Still active — hide the alert
            </Button>
            <Text className="mt-2 font-sans text-xs text-muted-foreground">
              Clears the &quot;Possibly cancelled&quot; badge for one billing cycle. If{" "}
              {merchant ?? "this merchant"} still doesn&apos;t charge by then, the alert comes back
              on its own.
            </Text>
          </View>
        ) : null}

        <View className="mt-5 border-t border-border pt-4 pb-8">
          <Button
            variant="danger"
            loading={override.isPending}
            onPress={() => {
              if (merchant) override.mutate({ merchantKey: merchant, op: "exclude" });
            }}
          >
            This isn&apos;t a bill
          </Button>
          <Text className="mt-2 font-sans text-xs text-muted-foreground">
            Removes {merchant ?? "this merchant"} from your recurring lists. You can undo right
            after, or re-detect it from the web bills page.
          </Text>
        </View>
      </ScrollView>
    </BottomSheet>
  );
}
