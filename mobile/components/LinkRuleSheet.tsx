import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useMutation } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { api } from "../lib/api";
import { messageForError } from "../lib/errors/messages";
import { BottomSheet, Button, CurrencyInput, Input, useToast } from "./ui";
import { colors } from "../constants/colors";
import { MIN_TOUCH_TARGET } from "../constants/spacing";

export interface LinkRuleSheetProps {
  isOpen: boolean;
  onClose: () => void;
  targetKind: "debt" | "goal";
  targetId: string;
  targetName: string;
}

/**
 * Create a transaction-link rule: future transactions at a merchant
 * automatically log a payment against this debt / contribution to this goal
 * (POST /api/transaction-links).
 */
export function LinkRuleSheet({ isOpen, onClose, targetKind, targetId, targetName }: LinkRuleSheetProps) {
  const toast = useToast();
  const [merchant, setMerchant] = useState("");
  const [mode, setMode] = useState<"full" | "fixed" | "principal">("full");
  const [fixedCents, setFixedCents] = useState<number | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setMerchant("");
    setMode("full");
    setFixedCents(null);
  }, [isOpen]);

  const create = useMutation({
    mutationFn: () =>
      api.transactionLinks.create({
        targetKind,
        targetId,
        merchant: merchant.trim(),
        applyMode: mode,
        fixedAmountCents: mode === "fixed" ? fixedCents : null,
      }),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      onClose();
      toast.show({
        message: `Done — payments at "${merchant.trim()}" will auto-apply to ${targetName}.`,
        variant: "success",
      });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const modes = [
    { value: "full", label: "Full Amount" },
    { value: "fixed", label: "Fixed Amount" },
    // Principal-only split applies to debts (interest isn't progress).
    ...(targetKind === "debt" ? [{ value: "principal", label: "Principal Only" } as const] : []),
  ] as const;

  return (
    <BottomSheet isOpen={isOpen} onClose={onClose} snapPoints={[0.55, 0.9]}>
      <View className="px-4">
        <Text className="mb-1 font-sans text-lg font-semibold text-foreground">
          Auto-apply payments
        </Text>
        <Text className="mb-3 font-sans text-xs text-muted-foreground">
          When a transaction at this merchant lands, Compound automatically counts it toward{" "}
          {targetName}.
        </Text>
        <Input
          label="Merchant"
          value={merchant}
          onChangeText={setMerchant}
          placeholder={targetKind === "debt" ? "e.g. Chase Card Payment" : "e.g. Vanguard"}
          maxLength={200}
        />
        <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">How much</Text>
        <View className="flex-row gap-2">
          {modes.map((m) => (
            <Pressable
              key={m.value}
              accessibilityRole="button"
              accessibilityState={{ selected: mode === m.value }}
              onPress={() => setMode(m.value)}
              className="flex-1 items-center justify-center rounded-xl px-2 py-2"
              style={{
                minHeight: MIN_TOUCH_TARGET,
                backgroundColor: mode === m.value ? colors.muted : colors.surface,
                borderWidth: 1,
                borderColor: mode === m.value ? colors.primary : colors.border,
              }}
            >
              <Text className="text-center font-sans text-xs font-medium text-foreground">
                {m.label}
              </Text>
            </Pressable>
          ))}
        </View>
        {mode === "fixed" ? (
          <View className="mt-3">
            <CurrencyInput label="Amount per Transaction" valueCents={fixedCents} onChangeCents={setFixedCents} />
          </View>
        ) : null}
        <View className="mt-5 pb-6">
          <Button
            onPress={() => create.mutate()}
            loading={create.isPending}
            disabled={
              merchant.trim().length === 0 || (mode === "fixed" && (!fixedCents || fixedCents <= 0))
            }
          >
            Create rule
          </Button>
        </View>
      </View>
    </BottomSheet>
  );
}
