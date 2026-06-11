import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useMutation } from "@tanstack/react-query";
import DateTimePicker from "@react-native-community/datetimepicker";
import * as Haptics from "expo-haptics";
import type { Goal } from "@compound/shared";
import { api } from "../lib/api";
import { queryKeys } from "../constants/queryKeys";
import { queryClient } from "../lib/queryClient";
import { messageForError } from "../lib/errors/messages";
import { BottomSheet, Button, CurrencyInput, Input, useToast } from "./ui";
import { colors } from "../constants/colors";
import { MIN_TOUCH_TARGET } from "../constants/spacing";

const GOAL_TYPES = [
  { value: "savings", label: "Savings" },
  { value: "emergency_fund", label: "Emergency fund" },
  { value: "sinking_fund", label: "Sinking fund" },
  { value: "debt_payoff", label: "Debt payoff" },
] as const;

const EMOJI_CHOICES = ["🎯", "🏖️", "🏠", "🚗", "💍", "🎓", "🛟", "✈️", "👶", "💻"];

export interface GoalFormSheetProps {
  isOpen: boolean;
  onClose: () => void;
  /** Present = edit mode (PATCH); absent = create (POST). */
  goal?: Pick<Goal, "id" | "title" | "type" | "emoji" | "targetAmount" | "targetDate"> | null;
}

export function GoalFormSheet({ isOpen, onClose, goal }: GoalFormSheetProps) {
  const toast = useToast();
  const [title, setTitle] = useState("");
  const [type, setType] = useState<(typeof GOAL_TYPES)[number]["value"]>("savings");
  const [emoji, setEmoji] = useState<string>(EMOJI_CHOICES[0] ?? "🎯");
  const [targetCents, setTargetCents] = useState<number | null>(null);
  const [hasDate, setHasDate] = useState(false);
  const [targetDate, setTargetDate] = useState<Date>(new Date());

  // Re-seed the form whenever the sheet opens for a different goal.
  useEffect(() => {
    if (!isOpen) return;
    setTitle(goal?.title ?? "");
    setType(goal?.type ?? "savings");
    setEmoji(goal?.emoji ?? EMOJI_CHOICES[0] ?? "🎯");
    setTargetCents(goal?.targetAmount ?? null);
    setHasDate(Boolean(goal?.targetDate));
    setTargetDate(goal?.targetDate ? new Date(goal.targetDate) : new Date());
  }, [isOpen, goal]);

  const save = useMutation({
    mutationFn: () => {
      const body = {
        title: title.trim(),
        type,
        emoji,
        targetAmount: targetCents ?? 0,
        targetDate: hasDate
          ? `${targetDate.getFullYear()}-${String(targetDate.getMonth() + 1).padStart(2, "0")}-${String(targetDate.getDate()).padStart(2, "0")}`
          : null,
      };
      return goal ? api.goals.update(goal.id, body) : api.goals.create(body);
    },
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      onClose();
      void queryClient.invalidateQueries({ queryKey: queryKeys.goals.all });
      if (goal) void queryClient.invalidateQueries({ queryKey: queryKeys.goals.detail(goal.id) });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  return (
    <BottomSheet isOpen={isOpen} onClose={onClose} snapPoints={[0.75, 0.95]}>
      <ScrollView className="px-4" keyboardShouldPersistTaps="handled">
        <Text className="mb-3 font-sans text-lg font-semibold text-foreground">
          {goal ? "Edit goal" : "New goal"}
        </Text>
        <Input label="Name" value={title} onChangeText={setTitle} placeholder="e.g. Emergency fund" maxLength={100} />
        <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">Type</Text>
        <View className="flex-row flex-wrap gap-2">
          {GOAL_TYPES.map((t) => (
            <Pressable
              key={t.value}
              accessibilityRole="button"
              accessibilityState={{ selected: type === t.value }}
              onPress={() => setType(t.value)}
              className="items-center justify-center rounded-full px-4"
              style={{
                minHeight: MIN_TOUCH_TARGET - 8,
                backgroundColor: type === t.value ? colors.primary : colors.surface,
                borderWidth: 1,
                borderColor: type === t.value ? colors.primary : colors.border,
              }}
            >
              <Text
                className="font-sans text-sm font-medium"
                style={{ color: type === t.value ? "#FFFFFF" : colors.foreground }}
              >
                {t.label}
              </Text>
            </Pressable>
          ))}
        </View>
        <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">Icon</Text>
        <View className="flex-row flex-wrap">
          {EMOJI_CHOICES.map((e) => (
            <Pressable
              key={e}
              accessibilityRole="button"
              accessibilityLabel={`Icon ${e}`}
              onPress={() => setEmoji(e)}
              className="items-center justify-center rounded-xl"
              style={{
                width: MIN_TOUCH_TARGET,
                height: MIN_TOUCH_TARGET,
                backgroundColor: emoji === e ? colors.muted : "transparent",
                borderWidth: emoji === e ? 1 : 0,
                borderColor: colors.primary,
              }}
            >
              <Text className="text-xl">{e}</Text>
            </Pressable>
          ))}
        </View>
        <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">Target amount</Text>
        <CurrencyInput valueCents={targetCents} onChangeCents={setTargetCents} />
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ checked: hasDate }}
          onPress={() => setHasDate((v) => !v)}
          className="mt-4 flex-row items-center gap-2 active:opacity-70"
          style={{ minHeight: MIN_TOUCH_TARGET }}
        >
          <Text className="font-sans text-base">{hasDate ? "☑" : "☐"}</Text>
          <Text className="font-sans text-sm font-medium text-foreground">Set a target date</Text>
        </Pressable>
        {hasDate ? (
          <DateTimePicker
            value={targetDate}
            mode="date"
            minimumDate={new Date()}
            onChange={(_e, d) => {
              if (d) setTargetDate(d);
            }}
          />
        ) : null}
        <View className="mt-5 pb-8">
          <Button
            onPress={() => save.mutate()}
            loading={save.isPending}
            disabled={title.trim().length === 0 || !targetCents || targetCents <= 0}
          >
            {goal ? "Save changes" : "Create goal"}
          </Button>
        </View>
      </ScrollView>
    </BottomSheet>
  );
}
