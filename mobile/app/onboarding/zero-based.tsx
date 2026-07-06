import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatCurrency } from "@compound/shared";
import { api, ApiError } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { useFinishMethodSetup } from "@/hooks/useFinishMethodSetup";
import { trackEvent } from "@/lib/analytics";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { FlowHeader } from "@/components/onboarding/FlowHeader";
import { Button, CurrencyInput, ErrorState, Input, SkeletonRow, useToast } from "@/components/ui";
import { colors, methodColors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

/** Mirrors ZERO_BASED_DEFAULT_GROUPS in lib/budget-methods/defaults.ts (the
 *  server's analytics allowlist) — keep in lockstep. */
const DEFAULT_GROUPS: readonly { group: string; categories: readonly string[] }[] = [
  { group: "Giving",         categories: ["Tithe", "Charity"] },
  { group: "Saving",         categories: ["Emergency fund", "Retirement", "Other savings goals"] },
  { group: "Housing",        categories: ["Rent/mortgage", "Utilities", "Internet", "Phone"] },
  { group: "Transportation", categories: ["Car payment", "Gas", "Insurance", "Maintenance"] },
  { group: "Food",           categories: ["Groceries", "Dining out"] },
  { group: "Personal",       categories: ["Clothing", "Personal care", "Entertainment", "Subscriptions"] },
  { group: "Lifestyle",      categories: ["Hobbies", "Gifts", "Pets"] },
];

type Step = 1 | 2 | 3;
const TOTAL_STEPS = 3;

interface CategoryDraft {
  key: string;
  name: string;
  group: string;
  cents: number | null;
}

function defaultDrafts(): CategoryDraft[] {
  return DEFAULT_GROUPS.flatMap((g) =>
    g.categories.map((name) => ({ key: `${g.group}:${name}`, name, group: g.group, cents: null })),
  );
}

/**
 * /onboarding/zero-based — give every dollar a job (mobile mirror of
 * ZeroBasedFlow.tsx on web): income → category budgets (assigned must equal
 * income exactly — the server rejects with `income_mismatch`) → review +
 * complete.
 */
export default function ZeroBasedFlowScreen() {
  const toast = useToast();
  const finish = useFinishMethodSetup();
  const [step, setStep] = useState<Step>(1);
  const [incomeCents, setIncomeCents] = useState<number | null>(null);
  const [drafts, setDrafts] = useState<CategoryDraft[]>(defaultDrafts);
  const [resumed, setResumed] = useState(false);

  // Resume: restore saved income + categories over the defaults.
  const setupState = useQuery({
    queryKey: queryKeys.budgetMethod.zeroBasedSetupState,
    queryFn: api.budgetMethod.zeroBased.setupState,
    staleTime: 0,
  });
  useEffect(() => {
    if (resumed || !setupState.data) return;
    setResumed(true);
    if (setupState.data.monthlyIncomeCents !== null) {
      setIncomeCents(setupState.data.monthlyIncomeCents);
    }
    // Income is read-only when synced from the (household-summed) profile
    // take-home — skip the income step (mirrors the web flow) so a synced user
    // is never stranded on a non-editable field.
    if (
      setupState.data.incomeSyncedFromProfile &&
      setupState.data.monthlyIncomeCents !== null &&
      setupState.data.monthlyIncomeCents > 0
    ) {
      setStep(2);
    }
    if (setupState.data.categories.length > 0) {
      setDrafts(
        [...setupState.data.categories]
          .sort((a, b) => a.sortOrder - b.sortOrder)
          .map((c, i) => ({
            key: `saved-${i}-${c.group}:${c.name}`,
            name: c.name,
            group: c.group,
            cents: c.monthlyBudgetCents,
          })),
      );
    }
  }, [resumed, setupState.data]);

  const assignedCents = drafts.reduce((sum, d) => sum + (d.cents ?? 0), 0);
  const leftCents = (incomeCents ?? 0) - assignedCents;

  const saveIncome = useMutation({
    mutationFn: (cents: number) => api.budgetMethod.zeroBased.saveIncome(cents),
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      trackEvent("onboarding_step_completed", { step: "zero-based-income" });
      setStep(2);
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const saveCategories = useMutation({
    mutationFn: () =>
      api.budgetMethod.zeroBased.saveCategories(
        drafts
          .filter((d) => d.name.trim().length > 0 && (d.cents ?? 0) > 0)
          .map((d, i) => ({
            name: d.name.trim(),
            group: d.group,
            monthlyBudgetCents: d.cents ?? 0,
            sortOrder: i,
          })),
      ),
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      trackEvent("onboarding_step_completed", { step: "zero-based-categories" });
      setStep(3);
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const complete = useMutation({
    mutationFn: () => api.budgetMethod.zeroBased.complete(),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      trackEvent("onboarding_step_completed", { step: "zero-based-complete" });
      finish();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === "income_mismatch") {
        setStep(2); // back to the budgets so the user can balance to zero
      }
      toast.show({ message: messageForError(err), variant: "error" });
    },
  });

  if (setupState.isError) {
    return (
      <Screen>
        <ErrorState onRetry={() => void setupState.refetch()} />
      </Screen>
    );
  }

  if (step === 1) {
    return (
      <Screen keyboardAware>
        <FlowHeader
          step={1}
          totalSteps={TOTAL_STEPS}
          title="What's your monthly income?"
          subtitle="Your take-home pay — every dollar of it will get a job in the next step."
        />
        <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 16 }} keyboardShouldPersistTaps="handled">
          {setupState.isLoading ? (
            <SkeletonRow />
          ) : (
            <>
              <CurrencyInput
                valueCents={incomeCents}
                onChangeCents={setIncomeCents}
                editable={setupState.data?.incomeSyncedFromProfile !== true}
                accessibilityLabel="Monthly take-home income"
              />
              {setupState.data?.incomeSyncedFromProfile === true ? (
                <Text className="mt-3 font-sans text-xs text-muted-foreground">
                  Synced from the take-home income on your profile — for households,
                  everyone&apos;s take-home combined. To change it, update your profile in
                  Settings.
                </Text>
              ) : null}
            </>
          )}
        </ScrollView>
        <View className="px-6 pb-6">
          <Button
            size="lg"
            loading={saveIncome.isPending}
            disabled={incomeCents === null || incomeCents <= 0}
            onPress={() => incomeCents !== null && saveIncome.mutate(incomeCents)}
          >
            Assign my dollars →
          </Button>
        </View>
      </Screen>
    );
  }

  if (step === 2) {
    const balanced = incomeCents !== null && leftCents === 0 && assignedCents > 0;
    return (
      <Screen keyboardAware>
        <FlowHeader
          step={2}
          totalSteps={TOTAL_STEPS}
          title="Give every dollar a job"
          subtitle="Assign your full income across categories until nothing is left over."
          onBack={() => setStep(1)}
        />
        {/* Sticky assigned-vs-income meter */}
        <View className="mx-6 mt-3 rounded-2xl p-3" style={{ backgroundColor: colors.muted }}>
          <Text
            className="font-sans text-sm font-bold"
            style={{ color: leftCents === 0 ? colors.success : leftCents > 0 ? colors.foreground : colors.danger }}
          >
            {leftCents > 0
              ? `${formatCurrency(leftCents, { compact: true })} left to assign`
              : leftCents < 0
                ? `${formatCurrency(Math.abs(leftCents), { compact: true })} over your income`
                : "Every dollar has a job ✓"}
          </Text>
          <Text className="mt-0.5 font-sans text-xs text-muted-foreground">
            {formatCurrency(assignedCents, { compact: true })} assigned of{" "}
            {formatCurrency(incomeCents ?? 0, { compact: true })} income
          </Text>
        </View>
        <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 12, paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
          {/* Preset group order first, then any extra groups a resumed setup
              carries (e.g. renamed on web). */}
          {[
            ...DEFAULT_GROUPS.map((g) => g.group),
            ...[...new Set(drafts.map((d) => d.group))].filter(
              (g) => !DEFAULT_GROUPS.some((dg) => dg.group === g),
            ),
          ].map((group) => {
            const rows = drafts
              .map((d, index) => ({ d, index }))
              .filter(({ d }) => d.group === group);
            if (rows.length === 0) return null;
            return (
              <View key={group} className="mb-4">
                <Text className="mb-2 font-sans text-xs font-bold uppercase tracking-widest text-muted-foreground">
                  {group}
                </Text>
                {rows.map(({ d, index }) => (
                  <View key={d.key} className="mb-2 flex-row items-center gap-2">
                    <Text className="flex-1 font-sans text-sm text-foreground" numberOfLines={1}>
                      {d.name}
                    </Text>
                    <View style={{ width: 140 }}>
                      <CurrencyInput
                        valueCents={d.cents}
                        onChangeCents={(cents) =>
                          setDrafts((prev) => prev.map((r, i) => (i === index ? { ...r, cents } : r)))
                        }
                        accessibilityLabel={`${d.name} monthly budget`}
                      />
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Remove ${d.name}`}
                      onPress={() => setDrafts((prev) => prev.filter((_, i) => i !== index))}
                      className="items-center justify-center active:opacity-70"
                      style={{ minHeight: MIN_TOUCH_TARGET, minWidth: 32 }}
                    >
                      <Text className="font-sans text-base text-muted-foreground">✕</Text>
                    </Pressable>
                  </View>
                ))}
                <AddCategoryRow
                  onAdd={(name) =>
                    setDrafts((prev) => [
                      ...prev,
                      { key: `${group}:${name}-${Date.now()}`, name, group, cents: null },
                    ])
                  }
                />
              </View>
            );
          })}
        </ScrollView>
        <View className="px-6 pb-6">
          <Button
            size="lg"
            loading={saveCategories.isPending}
            disabled={!balanced}
            onPress={() => saveCategories.mutate()}
          >
            {balanced ? "Lock it in →" : "Balance to zero to continue"}
          </Button>
        </View>
      </Screen>
    );
  }

  // Step 3 — review + complete
  const budgeted = drafts.filter((d) => (d.cents ?? 0) > 0);
  return (
    <Screen>
      <FlowHeader
        step={3}
        totalSteps={TOTAL_STEPS}
        title="Review your plan"
        subtitle={`${formatCurrency(incomeCents ?? 0, { compact: true })} of income, fully assigned across ${budgeted.length} categories.`}
        onBack={() => setStep(2)}
      />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 16, paddingBottom: 24 }}>
        {budgeted.map((d) => {
          const pct = incomeCents && incomeCents > 0 ? ((d.cents ?? 0) / incomeCents) * 100 : 0;
          return (
            <View key={d.key} className="mb-2">
              <View className="flex-row items-center justify-between">
                <Text className="flex-1 font-sans text-sm text-foreground" numberOfLines={1}>
                  {d.name}
                  <Text className="text-muted-foreground"> · {d.group}</Text>
                </Text>
                <Text className="font-sans text-sm font-semibold text-foreground">
                  {formatCurrency(d.cents ?? 0, { compact: true })}
                </Text>
              </View>
              <View className="mt-1 h-1.5 overflow-hidden rounded-full" style={{ backgroundColor: colors.muted }}>
                <View
                  className="h-full rounded-full"
                  style={{ width: `${Math.max(2, Math.min(100, pct))}%`, backgroundColor: methodColors.paceOk }}
                />
              </View>
            </View>
          );
        })}
      </ScrollView>
      <View className="px-6 pb-6">
        <Button size="lg" loading={complete.isPending} onPress={() => complete.mutate()}>
          Finish setup 🎉
        </Button>
      </View>
    </Screen>
  );
}

/** Inline "+ add category" row that expands to a name input. */
function AddCategoryRow({ onAdd }: { onAdd: (name: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");

  if (!editing) {
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => setEditing(true)}
        className="items-start justify-center active:opacity-70"
        style={{ minHeight: 36 }}
      >
        <Text className="font-sans text-sm font-semibold text-primary">＋ Add category</Text>
      </Pressable>
    );
  }
  return (
    <View className="flex-row items-center gap-2">
      <View className="flex-1">
        <Input
          value={name}
          autoFocus
          placeholder="Category name"
          onChangeText={setName}
          onSubmitEditing={() => {
            if (name.trim()) onAdd(name.trim());
            setName("");
            setEditing(false);
          }}
          accessibilityLabel="New category name"
        />
      </View>
      <Button
        variant="secondary"
        size="sm"
        onPress={() => {
          if (name.trim()) onAdd(name.trim());
          setName("");
          setEditing(false);
        }}
      >
        Add
      </Button>
    </View>
  );
}
