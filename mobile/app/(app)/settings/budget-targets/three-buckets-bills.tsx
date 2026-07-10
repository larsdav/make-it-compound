import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import ReanimatedSwipeable from "react-native-gesture-handler/ReanimatedSwipeable";
import { useRouter } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatCurrency } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { Button, Card, CurrencyInput, ErrorState, Input, SkeletonRow, useToast } from "@/components/ui";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

interface BillDraft {
  key: string;
  merchantName: string;
  amountCents: number | null;
  dueDayInput: string;
}

/**
 * Plan Ahead fixed-bills editor (Gap 13): tap to edit name/amount/due day
 * inline, swipe to delete, add at the bottom. Save clean-replaces through
 * the existing onboarding endpoint.
 */
export default function PlanAheadFixedBillsScreen() {
  const router = useRouter();
  const toast = useToast();
  const state = useQuery({
    queryKey: queryKeys.budgetMethod.targets,
    queryFn: api.budgetMethod.targets.state,
    staleTime: 30 * 1000,
  });
  const [bills, setBills] = useState<BillDraft[] | null>(null);

  useEffect(() => {
    if (bills === null && state.data?.planAhead) {
      setBills(
        state.data.planAhead.fixedBills.map((b) => ({
          key:          b.id,
          merchantName: b.merchantName,
          amountCents:  b.amountCents,
          dueDayInput:  b.dueDay !== null ? String(b.dueDay) : "",
        })),
      );
    }
  }, [bills, state.data]);

  const save = useMutation({
    mutationFn: (payload: { merchantName: string; amountCents: number; dueDay: number | null }[]) =>
      api.budgetMethod.planAhead.saveFixedBills(payload),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.targets });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      toast.show({ message: "Fixed bills updated", variant: "success" });
      router.back();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  function handleSave() {
    if (!bills) return;
    const payload: { merchantName: string; amountCents: number; dueDay: number | null }[] = [];
    for (const b of bills) {
      const dueDay = b.dueDayInput === "" ? null : Number(b.dueDayInput);
      if (!b.merchantName.trim() || b.amountCents === null) {
        toast.show({ message: "Every bill needs a name and a valid amount", variant: "error" });
        return;
      }
      if (dueDay !== null && (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31)) {
        toast.show({ message: "Due day must be between 1 and 31", variant: "error" });
        return;
      }
      payload.push({ merchantName: b.merchantName.trim(), amountCents: b.amountCents, dueDay });
    }
    save.mutate(payload);
  }

  if (state.isError) {
    return (
      <Screen>
        <Header title="Fixed Bills" />
        <ErrorState onRetry={() => void state.refetch()} />
      </Screen>
    );
  }

  const totalCents = (bills ?? []).reduce((sum, b) => sum + (b.amountCents ?? 0), 0);

  return (
    <Screen>
      <Header title="Fixed Bills" />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}>
        {bills === null ? (
          <Card>{[0, 1, 2, 3].map((i) => <SkeletonRow key={i} />)}</Card>
        ) : (
          <>
            <View className="gap-3">
              {bills.map((b) => (
                <ReanimatedSwipeable
                  key={b.key}
                  friction={2}
                  rightThreshold={60}
                  overshootRight={false}
                  renderRightActions={() => (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Remove ${b.merchantName || "bill"}`}
                      onPress={() => {
                        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                        setBills((rows) => (rows ?? []).filter((r) => r.key !== b.key));
                      }}
                      className="items-center justify-center rounded-2xl px-6"
                      style={{ backgroundColor: colors.danger, minHeight: MIN_TOUCH_TARGET }}
                    >
                      <Text className="font-sans text-sm font-semibold text-white">Remove</Text>
                    </Pressable>
                  )}
                >
                  <Card>
                    <Input
                      value={b.merchantName}
                      onChangeText={(t) =>
                        setBills((rows) =>
                          (rows ?? []).map((r) => (r.key === b.key ? { ...r, merchantName: t } : r)),
                        )
                      }
                      placeholder="Bill name"
                      accessibilityLabel="Bill name"
                    />
                    <View className="mt-2 flex-row items-center gap-3">
                      <View className="flex-1">
                        <CurrencyInput
                          valueCents={b.amountCents}
                          onChangeCents={(cents) =>
                            setBills((rows) =>
                              (rows ?? []).map((r) => (r.key === b.key ? { ...r, amountCents: cents } : r)),
                            )
                          }
                          accessibilityLabel={`Amount for ${b.merchantName || "bill"}`}
                        />
                      </View>
                      <View style={{ width: 88 }}>
                        <Input
                          value={b.dueDayInput}
                          onChangeText={(t) =>
                            setBills((rows) =>
                              (rows ?? []).map((r) => (r.key === b.key ? { ...r, dueDayInput: t } : r)),
                            )
                          }
                          inputMode="numeric"
                          keyboardType="number-pad"
                          placeholder="Due day"
                          accessibilityLabel={`Due day for ${b.merchantName || "bill"}`}
                        />
                      </View>
                    </View>
                  </Card>
                </ReanimatedSwipeable>
              ))}
            </View>

            <View className="mt-4">
              <Button
                variant="secondary"
                onPress={() =>
                  setBills((rows) => [
                    ...(rows ?? []),
                    { key: `new-${Date.now()}`, merchantName: "", amountCents: null, dueDayInput: "" },
                  ])
                }
              >
                Add bill
              </Button>
            </View>

            <View className="mt-4">
              <Button loading={save.isPending} onPress={handleSave}>
                Save
              </Button>
            </View>
          </>
        )}
      </ScrollView>

      {/* Monthly total, pinned under the list. */}
      {bills !== null ? (
        <View className="border-t border-border bg-surface px-4 py-3">
          <View className="flex-row items-center justify-between">
            <Text className="font-sans text-xs text-muted-foreground">Total</Text>
            <Text className="font-sans text-sm font-semibold text-foreground">
              {formatCurrency(totalCents)}/month
            </Text>
          </View>
        </View>
      ) : null}
    </Screen>
  );
}
