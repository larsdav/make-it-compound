import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatDate, type BudgetMethodWire } from "@compound/shared";
import { api, ApiError } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { METHOD_FLOW_ROUTE, METHOD_UNAVAILABLE_COPY } from "@/constants/budgetMethods";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { Button, Card, ErrorState, SkeletonRow, useToast } from "@/components/ui";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

/**
 * Settings → Budget method (mobile mirror of /app/settings/budget-method,
 * Sprint 5): the current method card plus the self-serve change flow.
 * Coach-managed clients (allowClientChoice=false) and household partners
 * (isSharedBudget) get an explanatory message instead of the change UI —
 * the server enforces both regardless (403 coach_controls_method /
 * owner_only). Confirm archives the current setup (data kept, restorable)
 * and routes to the restore offer when a prior setup for the new method
 * exists, else into that method's onboarding flow.
 */
export default function BudgetMethodSettingsScreen() {
  const router = useRouter();
  const toast = useToast();
  const [changing, setChanging] = useState(false);
  const [selected, setSelected] = useState<BudgetMethodWire | null>(null);

  const settings = useQuery({
    queryKey: queryKeys.budgetMethod.settings,
    queryFn: api.budgetMethod.settings,
    staleTime: 60 * 1000,
  });
  const picker = useQuery({
    queryKey: queryKeys.budgetMethod.picker,
    queryFn: api.budgetMethod.picker,
    staleTime: 60 * 1000,
    enabled: changing,
  });

  const change = useMutation({
    mutationFn: (budgetMethod: BudgetMethodWire) => api.budgetMethod.change(budgetMethod),
    onSuccess: (res) => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.settings });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      // Follow the server's decision: restore offer when a completed prior
      // setup exists for the new method, else straight into onboarding.
      if (res.hasPriorSetupForNewMethod) {
        router.push("/onboarding/restore-offer");
      } else if (selected) {
        router.push(METHOD_FLOW_ROUTE[selected]);
      }
    },
    onError: (err) => {
      // Offline / failed change: nothing was applied server-side — surface
      // the error and stay on the current method (no optimistic switch).
      if (err instanceof ApiError && err.code === "same_method") {
        setChanging(false);
        setSelected(null);
        return;
      }
      toast.show({ message: messageForError(err), variant: "error" });
    },
  });

  if (settings.isError) {
    return (
      <Screen>
        <Header title="Budget Method" />
        <ErrorState onRetry={() => void settings.refetch()} />
      </Screen>
    );
  }

  const s = settings.data;
  const options = (picker.data?.methods ?? []).filter((m) => m.method !== s?.method);
  const selectedOption = options.find((m) => m.method === selected) ?? null;

  return (
    <Screen>
      <Header title="Budget Method" />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}>
        {!s ? (
          <Card>{[0, 1].map((i) => <SkeletonRow key={i} />)}</Card>
        ) : (
          <>
            {/* Current method */}
            <Card style={{ marginBottom: 12 }}>
              <Text className="font-sans text-xs font-bold uppercase tracking-widest text-muted-foreground">
                Your method
              </Text>
              <Text className="mt-1 font-sans text-xl font-bold text-foreground">
                {s.methodName ?? "Not set up yet"}
              </Text>
              {s.methodDescription ? (
                <Text className="mt-1 font-sans text-sm text-muted-foreground">
                  {s.methodDescription}
                </Text>
              ) : null}
              {s.setupCompletedAt ? (
                <Text className="mt-2 font-sans text-xs text-muted-foreground">
                  Set up {formatDate(s.setupCompletedAt)}
                </Text>
              ) : s.method ? (
                <Text className="mt-2 font-sans text-xs" style={{ color: colors.warning }}>
                  Setup in progress
                </Text>
              ) : null}
            </Card>

            {/* Who controls it */}
            {s.isSharedBudget ? (
              <Card style={{ marginBottom: 12, backgroundColor: colors.muted }}>
                <Text className="font-sans text-sm text-foreground">
                  {s.sharedBudgetOwnerName
                    ? `${s.sharedBudgetOwnerName} manages the budget method for your household — you share one plan.`
                    : "Your partner manages the budget method for your household — you share one plan."}
                </Text>
              </Card>
            ) : !s.allowClientChoice ? (
              <Card style={{ marginBottom: 12, backgroundColor: colors.muted }}>
                <Text className="font-sans text-sm text-foreground">
                  {s.coachName
                    ? `${s.coachName} manages your budgeting method. Bring it up in your next session if you'd like to try a different approach.`
                    : "Your coach manages your budgeting method. Bring it up in your next session if you'd like to try a different approach."}
                </Text>
              </Card>
            ) : !changing ? (
              s.method && s.setupCompletedAt ? (
                <Button onPress={() => setChanging(true)}>Change method</Button>
              ) : s.method && !s.setupCompletedAt ? (
                <Button onPress={() => router.push(METHOD_FLOW_ROUTE[s.method as BudgetMethodWire])}>
                  Continue setup
                </Button>
              ) : (
                <Button onPress={() => router.push("/onboarding/welcome-back")}>
                  Pick my method
                </Button>
              )
            ) : (
              <>
                <Text className="mb-2 font-sans text-sm font-bold text-foreground">
                  Switch from {s.methodName ?? "your current method"}
                </Text>
                {picker.isLoading ? (
                  <Card>{[0, 1, 2].map((i) => <SkeletonRow key={i} />)}</Card>
                ) : picker.isError ? (
                  <Card>
                    <Text className="font-sans text-sm text-muted-foreground">
                      Couldn&apos;t load the method list.{" "}
                      <Text className="font-semibold text-primary" onPress={() => void picker.refetch()}>
                        Try again
                      </Text>
                    </Text>
                  </Card>
                ) : (
                  <View className="gap-2">
                    {options.map((m) => {
                      const isSelected = selected === m.method;
                      return (
                        <Pressable
                          key={m.method}
                          accessibilityRole="radio"
                          accessibilityState={{ checked: isSelected, disabled: !m.available }}
                          disabled={!m.available}
                          onPress={() => setSelected(m.method)}
                          className="rounded-2xl border bg-surface p-4 active:opacity-80"
                          style={{
                            minHeight: MIN_TOUCH_TARGET,
                            borderColor: isSelected ? colors.primary : colors.border,
                            borderWidth: isSelected ? 2 : 1,
                            opacity: m.available ? 1 : 0.55,
                          }}
                        >
                          <Text className="font-sans text-base font-bold text-foreground">{m.name}</Text>
                          <Text className="mt-0.5 font-sans text-xs text-muted-foreground">
                            {m.description}
                          </Text>
                          <Text className="mt-0.5 font-sans text-xs text-muted-foreground">{m.goodFor}</Text>
                          {!m.available ? (
                            <Text className="mt-1 font-sans text-xs font-semibold" style={{ color: colors.warning }}>
                              🔒{" "}
                              {m.unavailableReason
                                ? METHOD_UNAVAILABLE_COPY[m.unavailableReason]
                                : "Requires a coach with a published framework"}
                            </Text>
                          ) : null}
                        </Pressable>
                      );
                    })}
                  </View>
                )}

                {selectedOption ? (
                  <View className="mt-3 rounded-2xl p-4" style={{ backgroundColor: colors.warningSurface }}>
                    <Text className="font-sans text-sm text-foreground">
                      Switching methods will archive your current {s.methodName ?? "budget"} setup.
                      Your transaction history stays intact. If you switch back later, we&apos;ll
                      offer to restore your previous setup.
                    </Text>
                  </View>
                ) : null}

                <View className="mt-4 gap-3">
                  <Button
                    loading={change.isPending}
                    disabled={!selectedOption}
                    onPress={() => selected && change.mutate(selected)}
                  >
                    {selectedOption ? `Switch to ${selectedOption.name}` : "Switch method"}
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={change.isPending}
                    onPress={() => {
                      setChanging(false);
                      setSelected(null);
                    }}
                  >
                    Keep my current setup
                  </Button>
                </View>
              </>
            )}
          </>
        )}
      </ScrollView>
    </Screen>
  );
}
