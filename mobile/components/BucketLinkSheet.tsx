import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import type { MethodBucketLinkedTargetWire } from "@compound/shared";
import { formatCurrency } from "@compound/shared";
import { api } from "../lib/api";
import { queryKeys } from "../constants/queryKeys";
import { queryClient } from "../lib/queryClient";
import { messageForError } from "../lib/errors/messages";
import { BottomSheet, Button, CurrencyInput, useToast } from "./ui";
import { colors } from "../constants/colors";
import { MIN_TOUCH_TARGET } from "../constants/spacing";

export interface BucketLinkSheetProps {
  isOpen: boolean;
  onClose: () => void;
  method: "envelope" | "zero_based";
  bucketId: string;
  bucketName: string;
  /** The bucket's current link (from the summary/targets payload); null = none. */
  linked: MethodBucketLinkedTargetWire | null;
}

function invalidateAfterLinkChange() {
  void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.envelopeSummary });
  void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.zeroBasedSummary });
  void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.targets });
  // Link creation back-applies the bucket's current-month spending, so the
  // target's balance/progress may have just changed.
  void queryClient.invalidateQueries({ queryKey: queryKeys.debts.all });
  void queryClient.invalidateQueries({ queryKey: queryKeys.goals.all });
}

/**
 * Bucket → goal/debt link editor (migration 0099, owner-only): transactions
 * mapped into the envelope / zero-based category automatically count toward
 * the linked debt (balance drops) or goal (progress grows); moving a
 * transaction out reverses it. Targets tied to a connected account update on
 * their own and are excluded (server code `target_not_linkable`).
 * POST/DELETE /api/settings/budget/method-links.
 */
export function BucketLinkSheet({ isOpen, onClose, method, bucketId, bucketName, linked }: BucketLinkSheetProps) {
  const toast = useToast();
  const [selection, setSelection] = useState<{ kind: "debt" | "goal"; id: string } | null>(null);
  const [mode, setMode] = useState<"full" | "fixed" | "principal">("full");
  const [fixedCents, setFixedCents] = useState<number | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setSelection(linked ? { kind: linked.kind, id: linked.id } : null);
    setMode(linked?.applyMode ?? "full");
    setFixedCents(null);
  }, [isOpen, linked]);

  const goals = useQuery({ queryKey: queryKeys.goals.all, queryFn: api.goals.list, enabled: isOpen });
  const debts = useQuery({ queryKey: queryKeys.debts.all, queryFn: api.debts.list, enabled: isOpen });

  // Manual targets only — account-linked ones update automatically.
  const debtOptions = (debts.data?.debts ?? []).filter((d) => !d.accountId);
  const goalOptions = (goals.data?.goals ?? []).filter((g) => !g.accountId && g.status === "active");
  // The caller HAS goals/debts but every one is account-linked — the empty
  // state then explains the exclusion instead of "create one".
  const allAccountLinked =
    debtOptions.length === 0 &&
    goalOptions.length === 0 &&
    ((debts.data?.debts.length ?? 0) > 0 || (goals.data?.goals.length ?? 0) > 0);

  const save = useMutation({
    mutationFn: () =>
      api.budgetMethod.targets.setBucketLink({
        method,
        bucketId,
        targetKind: selection!.kind,
        targetId: selection!.id,
        applyMode: mode,
        fixedAmountCents: mode === "fixed" ? fixedCents : null,
      }),
    onSuccess: (saved) => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      invalidateAfterLinkChange();
      onClose();
      toast.show({
        message: saved.backAppliedCents
          ? `Linked — ${formatCurrency(saved.backAppliedCents)} already spent this month applied.`
          : `Linked — spending in ${bucketName} now counts toward it.`,
        variant: "success",
      });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const remove = useMutation({
    mutationFn: () => api.budgetMethod.targets.removeBucketLink(method, bucketId),
    onSuccess: () => {
      invalidateAfterLinkChange();
      onClose();
      toast.show({ message: "Link removed", variant: "success" });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const modes = [
    { value: "full", label: "Full amount" },
    { value: "fixed", label: "Fixed amount" },
    // Principal-only split applies to debts (interest isn't progress).
    ...(selection?.kind === "debt" ? [{ value: "principal", label: "Principal only" } as const] : []),
  ] as const;

  function renderOption(kind: "debt" | "goal", id: string, name: string) {
    const selected = selection?.kind === kind && selection.id === id;
    return (
      <Pressable
        key={`${kind}:${id}`}
        accessibilityRole="button"
        accessibilityState={{ selected }}
        onPress={() => {
          setSelection({ kind, id });
          if (kind === "goal" && mode === "principal") setMode("full");
        }}
        className="flex-row items-center justify-between rounded-xl px-3 py-2"
        style={{
          minHeight: MIN_TOUCH_TARGET,
          backgroundColor: selected ? colors.muted : colors.surface,
          borderWidth: 1,
          borderColor: selected ? colors.primary : colors.border,
        }}
      >
        <Text className="flex-1 pr-2 font-sans text-sm text-foreground" numberOfLines={1}>
          {name}
        </Text>
        <Text className="font-sans text-xs text-muted-foreground">{kind === "debt" ? "Debt" : "Goal"}</Text>
      </Pressable>
    );
  }

  return (
    <BottomSheet isOpen={isOpen} onClose={onClose} snapPoints={[0.7, 0.95]}>
      <View className="px-4" style={{ maxHeight: "100%" }}>
        <Text className="mb-1 font-sans text-lg font-semibold text-foreground">
          Link {bucketName} to a goal or debt
        </Text>
        <Text className="mb-3 font-sans text-xs text-muted-foreground">
          Spending assigned to {bucketName} will automatically count toward the linked goal or
          debt; moving a transaction out reverses it. Targets tied to a connected account update
          on their own and aren&apos;t listed.
        </Text>
        <ScrollView style={{ maxHeight: 240 }}>
          <View className="gap-2">
            {debtOptions.length > 0 ? (
              <Text className="font-sans text-xs font-semibold uppercase text-muted-foreground">Debts</Text>
            ) : null}
            {debtOptions.map((d) => renderOption("debt", d.id, d.name))}
            {goalOptions.length > 0 ? (
              <Text className="mt-1 font-sans text-xs font-semibold uppercase text-muted-foreground">Goals</Text>
            ) : null}
            {goalOptions.map((g) => renderOption("goal", g.id, g.title))}
            {!goals.isLoading && !debts.isLoading && debtOptions.length === 0 && goalOptions.length === 0 ? (
              <Text className="font-sans text-sm text-muted-foreground">
                {allAccountLinked
                  ? "Your goals and debts are all tied to connected accounts — they update on their own and don't need a link. Create a manually-tracked goal or debt to link it here."
                  : "No goals or debts to link yet — create one from the Goals or Debts screen first."}
              </Text>
            ) : null}
          </View>
        </ScrollView>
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
            <CurrencyInput label="Amount per transaction" valueCents={fixedCents} onChangeCents={setFixedCents} />
          </View>
        ) : null}
        <View className="mt-5 gap-3 pb-6">
          <Button
            onPress={() => save.mutate()}
            loading={save.isPending}
            disabled={!selection || (mode === "fixed" && (!fixedCents || fixedCents <= 0))}
          >
            Save link
          </Button>
          {linked ? (
            <Button variant="secondary" onPress={() => remove.mutate()} loading={remove.isPending}>
              Remove link
            </Button>
          ) : null}
        </View>
      </View>
    </BottomSheet>
  );
}
