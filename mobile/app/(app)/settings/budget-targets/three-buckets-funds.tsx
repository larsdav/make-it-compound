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
import {
  ActionSheet,
  Button,
  Card,
  CurrencyInput,
  ErrorState,
  Input,
  SkeletonRow,
  useToast,
} from "@/components/ui";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

interface FundDraft {
  key: string;
  name: string;
  monthlyContributionCents: number | null;
  annualTargetCents: number | null;
  savedToDateCents: number;
}

/**
 * Plan Ahead sinking-funds editor (Gap 13): tap to edit contribution/target
 * inline, swipe to delete (confirmation sheet when the fund has saved
 * progress), add at the bottom. Save clean-replaces through the existing
 * onboarding endpoint.
 */
export default function PlanAheadSinkingFundsScreen() {
  const router = useRouter();
  const toast = useToast();
  const state = useQuery({
    queryKey: queryKeys.budgetMethod.targets,
    queryFn: api.budgetMethod.targets.state,
    staleTime: 30 * 1000,
  });
  const [funds, setFunds] = useState<FundDraft[] | null>(null);
  const [confirmRemoveKey, setConfirmRemoveKey] = useState<string | null>(null);

  useEffect(() => {
    if (funds === null && state.data?.planAhead) {
      setFunds(
        state.data.planAhead.sinkingFunds.map((f) => ({
          key:                      f.id,
          name:                     f.name,
          monthlyContributionCents: f.monthlyContributionCents,
          annualTargetCents:        f.annualTargetCents,
          savedToDateCents:         f.savedToDateCents,
        })),
      );
    }
  }, [funds, state.data]);

  const save = useMutation({
    mutationFn: (
      payload: { name: string; monthlyContributionCents: number; annualTargetCents: number }[],
    ) => api.budgetMethod.planAhead.saveSinkingFunds(payload),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.targets });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      toast.show({ message: "Sinking funds updated", variant: "success" });
      router.back();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  function removeFund(key: string) {
    setFunds((rows) => (rows ?? []).filter((r) => r.key !== key));
  }

  function requestRemove(fund: FundDraft) {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (fund.savedToDateCents > 0) {
      setConfirmRemoveKey(fund.key);
    } else {
      removeFund(fund.key);
    }
  }

  function handleSave() {
    if (!funds) return;
    const payload: { name: string; monthlyContributionCents: number; annualTargetCents: number }[] = [];
    for (const f of funds) {
      if (!f.name.trim() || f.monthlyContributionCents === null || f.annualTargetCents === null) {
        toast.show({
          message: "Every fund needs a name, a monthly contribution, and an annual target",
          variant: "error",
        });
        return;
      }
      payload.push({
        name:                     f.name.trim(),
        monthlyContributionCents: f.monthlyContributionCents,
        annualTargetCents:        f.annualTargetCents,
      });
    }
    save.mutate(payload);
  }

  if (state.isError) {
    return (
      <Screen>
        <Header title="Sinking Funds" />
        <ErrorState onRetry={() => void state.refetch()} />
      </Screen>
    );
  }

  const totalCents = (funds ?? []).reduce((sum, f) => sum + (f.monthlyContributionCents ?? 0), 0);
  const confirmFund = (funds ?? []).find((f) => f.key === confirmRemoveKey) ?? null;

  return (
    <Screen>
      <Header title="Sinking Funds" />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}>
        {funds === null ? (
          <Card>{[0, 1, 2, 3].map((i) => <SkeletonRow key={i} />)}</Card>
        ) : (
          <>
            <View className="gap-3">
              {funds.map((f) => (
                <ReanimatedSwipeable
                  key={f.key}
                  friction={2}
                  rightThreshold={60}
                  overshootRight={false}
                  renderRightActions={() => (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Remove ${f.name || "fund"}`}
                      onPress={() => requestRemove(f)}
                      className="items-center justify-center rounded-2xl px-6"
                      style={{ backgroundColor: colors.danger, minHeight: MIN_TOUCH_TARGET }}
                    >
                      <Text className="font-sans text-sm font-semibold text-white">Remove</Text>
                    </Pressable>
                  )}
                >
                  <Card>
                    <Input
                      value={f.name}
                      onChangeText={(t) =>
                        setFunds((rows) => (rows ?? []).map((r) => (r.key === f.key ? { ...r, name: t } : r)))
                      }
                      placeholder="Fund name"
                      accessibilityLabel="Fund name"
                    />
                    <View className="mt-2 flex-row items-center gap-3">
                      <View className="flex-1">
                        <Text className="mb-1 font-sans text-xs text-muted-foreground">Monthly</Text>
                        <CurrencyInput
                          valueCents={f.monthlyContributionCents}
                          onChangeCents={(cents) =>
                            setFunds((rows) =>
                              (rows ?? []).map((r) =>
                                r.key === f.key ? { ...r, monthlyContributionCents: cents } : r,
                              ),
                            )
                          }
                          accessibilityLabel={`Monthly contribution for ${f.name || "fund"}`}
                        />
                      </View>
                      <View className="flex-1">
                        <Text className="mb-1 font-sans text-xs text-muted-foreground">Annual target</Text>
                        <CurrencyInput
                          valueCents={f.annualTargetCents}
                          onChangeCents={(cents) =>
                            setFunds((rows) =>
                              (rows ?? []).map((r) =>
                                r.key === f.key ? { ...r, annualTargetCents: cents } : r,
                              ),
                            )
                          }
                          accessibilityLabel={`Annual target for ${f.name || "fund"}`}
                        />
                      </View>
                    </View>
                    {f.savedToDateCents > 0 ? (
                      <Text className="mt-2 font-sans text-xs text-muted-foreground">
                        Saved so far: {formatCurrency(f.savedToDateCents)}
                      </Text>
                    ) : null}
                  </Card>
                </ReanimatedSwipeable>
              ))}
            </View>

            <View className="mt-4">
              <Button
                variant="secondary"
                onPress={() =>
                  setFunds((rows) => [
                    ...(rows ?? []),
                    {
                      key: `new-${Date.now()}`,
                      name: "",
                      monthlyContributionCents: null,
                      annualTargetCents: null,
                      savedToDateCents: 0,
                    },
                  ])
                }
              >
                Add fund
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
      {funds !== null ? (
        <View className="border-t border-border bg-surface px-4 py-3">
          <View className="flex-row items-center justify-between">
            <Text className="font-sans text-xs text-muted-foreground">Total</Text>
            <Text className="font-sans text-sm font-semibold text-foreground">
              {formatCurrency(totalCents)}/month
            </Text>
          </View>
        </View>
      ) : null}

      <ActionSheet
        isOpen={confirmRemoveKey !== null}
        onClose={() => setConfirmRemoveKey(null)}
        title={
          confirmFund
            ? `Remove ${confirmFund.name}? Your saved amount will be cleared.`
            : "Remove this fund?"
        }
        actions={[
          {
            label: "Remove Fund",
            variant: "danger",
            onPress: () => {
              if (confirmRemoveKey) removeFund(confirmRemoveKey);
              setConfirmRemoveKey(null);
            },
          },
        ]}
      />
    </Screen>
  );
}
