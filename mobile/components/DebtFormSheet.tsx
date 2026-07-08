import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useMutation } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import type { Debt } from "@compound/shared";
import { api } from "../lib/api";
import { queryKeys } from "../constants/queryKeys";
import { queryClient } from "../lib/queryClient";
import { messageForError } from "../lib/errors/messages";
import { BottomSheet, Button, CurrencyInput, Input, useToast } from "./ui";
import { colors } from "../constants/colors";
import { MIN_TOUCH_TARGET } from "../constants/spacing";

const DEBT_TYPES = [
  { value: "credit_card", label: "Credit Card" },
  { value: "student_loan", label: "Student Loan" },
  { value: "auto_loan", label: "Auto Loan" },
  { value: "mortgage", label: "Mortgage" },
  { value: "personal_loan", label: "Personal Loan" },
  { value: "medical", label: "Medical" },
  { value: "other", label: "Other" },
] as const;

export interface DebtFormSheetProps {
  isOpen: boolean;
  onClose: () => void;
  /** Present = edit mode (PATCH); absent = create (POST). */
  debt?: Pick<
    Debt,
    "id" | "name" | "type" | "balanceCents" | "originalBalanceCents" | "aprBasisPoints" | "minPaymentCents" | "payoffStrategy" | "treatment"
  > | null;
}

export function DebtFormSheet({ isOpen, onClose, debt }: DebtFormSheetProps) {
  const toast = useToast();
  const [name, setName] = useState("");
  const [type, setType] = useState<string>("credit_card");
  const [balanceCents, setBalanceCents] = useState<number | null>(null);
  const [originalCents, setOriginalCents] = useState<number | null>(null);
  const [minPaymentCents, setMinPaymentCents] = useState<number | null>(null);
  const [aprText, setAprText] = useState("");
  const [strategy, setStrategy] = useState<"avalanche" | "snowball">("avalanche");
  const [treatment, setTreatment] = useState<"auto" | "payoff" | "strategic">("auto");

  useEffect(() => {
    if (!isOpen) return;
    setName(debt?.name ?? "");
    setType(debt?.type ?? "credit_card");
    setBalanceCents(debt?.balanceCents ?? null);
    setOriginalCents(debt?.originalBalanceCents ?? null);
    setMinPaymentCents(debt?.minPaymentCents ?? null);
    setAprText(debt ? (debt.aprBasisPoints / 100).toFixed(2) : "");
    setStrategy(debt?.payoffStrategy ?? "avalanche");
    setTreatment(debt?.treatment ?? "auto");
  }, [isOpen, debt]);

  const aprBasisPoints = Math.round(Number.parseFloat(aprText || "0") * 100);
  const aprValid = Number.isFinite(aprBasisPoints) && aprBasisPoints >= 0 && aprBasisPoints <= 10_000;

  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: name.trim(),
        type,
        balanceCents: balanceCents ?? 0,
        // New debts default original = current unless the user sets it on edit.
        originalBalanceCents: originalCents ?? balanceCents ?? 0,
        aprBasisPoints: aprValid ? aprBasisPoints : 0,
        minPaymentCents: minPaymentCents ?? 0,
        payoffStrategy: strategy,
        // Server stores "auto" as NULL (no override) — same as the web action.
        treatment,
      };
      return debt ? api.debts.update(debt.id, body) : api.debts.create(body);
    },
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      onClose();
      void queryClient.invalidateQueries({ queryKey: queryKeys.debts.all });
      if (debt) void queryClient.invalidateQueries({ queryKey: queryKeys.debts.detail(debt.id) });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  return (
    <BottomSheet isOpen={isOpen} onClose={onClose} snapPoints={[0.8, 0.95]}>
      <ScrollView className="flex-1 px-4" keyboardShouldPersistTaps="handled">
        <Text className="mb-3 font-sans text-lg font-semibold text-foreground">
          {debt ? "Edit debt" : "New debt"}
        </Text>
        <Input label="Name" value={name} onChangeText={setName} placeholder="e.g. Chase Sapphire" maxLength={100} autoCapitalize="sentences" />
        <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">Type</Text>
        <View className="flex-row flex-wrap gap-2">
          {DEBT_TYPES.map((t) => (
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
        <View className="mt-4">
          <CurrencyInput label="Current Balance" valueCents={balanceCents} onChangeCents={setBalanceCents} />
        </View>
        {debt ? (
          <View className="mt-3">
            <CurrencyInput
              label="Original Balance"
              valueCents={originalCents}
              onChangeCents={setOriginalCents}
            />
          </View>
        ) : null}
        <View className="mt-3">
          <Input
            label="APR %"
            value={aprText}
            onChangeText={setAprText}
            inputMode="decimal"
            keyboardType="decimal-pad"
            placeholder="e.g. 21.99"
            error={aprText !== "" && !aprValid ? "APR must be between 0 and 100" : undefined}
          />
        </View>
        <View className="mt-3">
          <CurrencyInput
            label="Minimum Monthly Payment"
            valueCents={minPaymentCents}
            onChangeCents={setMinPaymentCents}
          />
        </View>
        <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">
          Payoff strategy
        </Text>
        <View className="flex-row gap-2">
          {(
            [
              { value: "avalanche", label: "Avalanche (highest APR first)" },
              { value: "snowball", label: "Snowball (smallest first)" },
            ] as const
          ).map((s) => (
            <Pressable
              key={s.value}
              accessibilityRole="button"
              accessibilityState={{ selected: strategy === s.value }}
              onPress={() => setStrategy(s.value)}
              className="flex-1 items-center justify-center rounded-xl px-2 py-2"
              style={{
                minHeight: MIN_TOUCH_TARGET,
                backgroundColor: strategy === s.value ? colors.muted : colors.surface,
                borderWidth: 1,
                borderColor: strategy === s.value ? colors.primary : colors.border,
              }}
            >
              <Text className="text-center font-sans text-xs font-medium text-foreground">
                {s.label}
              </Text>
            </Pressable>
          ))}
        </View>
        <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">
          Freedom classification
        </Text>
        <View className="flex-row flex-wrap gap-2">
          {(
            [
              { value: "auto", label: "Automatic" },
              { value: "payoff", label: "Crush it" },
              { value: "strategic", label: "Good debt" },
            ] as const
          ).map((t) => (
            <Pressable
              key={t.value}
              accessibilityRole="button"
              accessibilityState={{ selected: treatment === t.value }}
              onPress={() => setTreatment(t.value)}
              className="items-center justify-center rounded-full px-4"
              style={{
                minHeight: MIN_TOUCH_TARGET - 8,
                backgroundColor: treatment === t.value ? colors.primary : colors.surface,
                borderWidth: 1,
                borderColor: treatment === t.value ? colors.primary : colors.border,
              }}
            >
              <Text
                className="font-sans text-sm font-medium"
                style={{ color: treatment === t.value ? colors.onPrimary : colors.foreground }}
              >
                {t.label}
              </Text>
            </Pressable>
          ))}
        </View>
        <Text className="mt-1 font-sans text-xs text-muted-foreground">
          How your freedom date treats this debt. Automatic classifies high-rate debt as
          &ldquo;crush it&rdquo; and mortgages as &ldquo;good debt.&rdquo;
        </Text>
        <View className="mt-5 pb-8">
          <Button
            onPress={() => save.mutate()}
            loading={save.isPending}
            disabled={
              name.trim().length === 0 ||
              !balanceCents ||
              balanceCents <= 0 ||
              !minPaymentCents ||
              minPaymentCents <= 0 ||
              !aprValid
            }
          >
            {debt ? "Save changes" : "Add debt"}
          </Button>
        </View>
      </ScrollView>
    </BottomSheet>
  );
}
