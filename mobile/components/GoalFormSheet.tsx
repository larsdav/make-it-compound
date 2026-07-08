import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import type { Goal } from "@compound/shared";
import { formatCurrency, parseApiDate } from "@compound/shared";
import { api } from "../lib/api";
import { queryKeys } from "../constants/queryKeys";
import { queryClient } from "../lib/queryClient";
import { messageForError } from "../lib/errors/messages";
import { BottomSheet, Button, CurrencyInput, DateField, Input, useToast } from "./ui";
import { colors } from "../constants/colors";
import { MIN_TOUCH_TARGET } from "../constants/spacing";

const GOAL_TYPES = [
  { value: "savings", label: "Savings" },
  { value: "emergency_fund", label: "Emergency Fund" },
  { value: "sinking_fund", label: "Sinking Fund" },
  { value: "debt_payoff", label: "Debt Payoff" },
] as const;

const EMOJI_CHOICES = ["🎯", "🏖️", "🏠", "🚗", "💍", "🎓", "🛟", "✈️", "👶", "💻"];

export interface GoalFormSheetProps {
  isOpen: boolean;
  onClose: () => void;
  /** Present = edit mode (PATCH); absent = create (POST). */
  goal?: Pick<Goal, "id" | "title" | "type" | "emoji" | "targetAmount" | "targetDate" | "accountId"> | null;
}

export function GoalFormSheet({ isOpen, onClose, goal }: GoalFormSheetProps) {
  const toast = useToast();
  const [title, setTitle] = useState("");
  const [type, setType] = useState<(typeof GOAL_TYPES)[number]["value"]>("savings");
  const [emoji, setEmoji] = useState<string>(EMOJI_CHOICES[0] ?? "🎯");
  const [targetCents, setTargetCents] = useState<number | null>(null);
  const [hasDate, setHasDate] = useState(false);
  const [targetDate, setTargetDate] = useState<Date>(new Date());
  const [accountId, setAccountId] = useState<string | null>(null);

  // Live accounts to offer as a balance-tracking link. Only fetched while the
  // sheet is open. Mirrors the web /app/goals "Linked account" dropdown.
  const accounts = useQuery({
    queryKey: queryKeys.accounts,
    queryFn: api.accounts.list,
    enabled: isOpen,
    staleTime: 5 * 60 * 1000,
  });

  // Re-seed the form whenever the sheet opens for a different goal.
  useEffect(() => {
    if (!isOpen) return;
    setTitle(goal?.title ?? "");
    setType(goal?.type ?? "savings");
    setEmoji(goal?.emoji ?? EMOJI_CHOICES[0] ?? "🎯");
    setTargetCents(goal?.targetAmount ?? null);
    setHasDate(Boolean(goal?.targetDate));
    // targetDate is a wire "YYYY-MM-DD" — parse as LOCAL (never new Date(str),
    // which is UTC midnight and shows/re-saves a day early in US zones).
    setTargetDate(goal?.targetDate ? parseApiDate(goal.targetDate) : new Date());
    setAccountId(goal?.accountId ?? null);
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
        accountId,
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
      <ScrollView className="flex-1 px-4" keyboardShouldPersistTaps="handled">
        <Text className="mb-3 font-sans text-lg font-semibold text-foreground">
          {goal ? "Edit goal" : "New goal"}
        </Text>
        <Input label="Name" value={title} onChangeText={setTitle} placeholder="e.g. Emergency fund" maxLength={100} autoCapitalize="sentences" returnKeyType="next" />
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
                style={{ color: type === t.value ? colors.onPrimary : colors.foreground }}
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
          <DateField value={targetDate} minimumDate={new Date()} onChange={setTargetDate} />
        ) : null}

        {/* Linked account — when set, progress tracks the account balance
            automatically (deposits/withdrawals move the goal) instead of
            manual contributions. Web parity: /app/goals "Linked account". */}
        <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">
          Linked account (optional)
        </Text>
        <View className="flex-row flex-wrap gap-2">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: accountId === null }}
            onPress={() => setAccountId(null)}
            className="items-center justify-center rounded-full px-4"
            style={{
              minHeight: MIN_TOUCH_TARGET - 8,
              backgroundColor: accountId === null ? colors.primary : colors.surface,
              borderWidth: 1,
              borderColor: accountId === null ? colors.primary : colors.border,
            }}
          >
            <Text
              className="font-sans text-sm font-medium"
              style={{ color: accountId === null ? colors.onPrimary : colors.foreground }}
            >
              None
            </Text>
          </Pressable>
          {(accounts.data?.accounts ?? []).map((a) => {
            const selected = accountId === a.id;
            return (
              <Pressable
                key={a.id}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                onPress={() => setAccountId(a.id)}
                className="items-center justify-center rounded-full px-4"
                style={{
                  minHeight: MIN_TOUCH_TARGET - 8,
                  backgroundColor: selected ? colors.primary : colors.surface,
                  borderWidth: 1,
                  borderColor: selected ? colors.primary : colors.border,
                }}
              >
                <Text
                  className="font-sans text-sm font-medium"
                  style={{ color: selected ? colors.onPrimary : colors.foreground }}
                >
                  {a.name}
                  {a.mask ? ` ····${a.mask}` : ""}
                </Text>
              </Pressable>
            );
          })}
        </View>
        {accountId ? (
          <Text className="mt-2 font-sans text-xs text-muted-foreground">
            Progress tracks this account&apos;s balance automatically — deposits and
            withdrawals move the goal, so manual contributions are disabled.
            {(() => {
              const a = accounts.data?.accounts.find((x) => x.id === accountId);
              return a ? ` Current balance ${formatCurrency(a.currentBalanceCents)}.` : "";
            })()}
          </Text>
        ) : (
          <Text className="mt-2 font-sans text-xs text-muted-foreground">
            Leave as None to track this goal with manual contributions.
          </Text>
        )}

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
