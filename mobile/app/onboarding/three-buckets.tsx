import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatCurrency, monthLabel } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { useFinishMethodSetup } from "@/hooks/useFinishMethodSetup";
import { trackEvent } from "@/lib/analytics";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { FlowHeader } from "@/components/onboarding/FlowHeader";
import {
  Button,
  CurrencyInput,
  ErrorState,
  Input,
  SkeletonRow,
  useToast,
} from "@/components/ui";
import { colors, methodColors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

/** Mirrors SUGGESTED_SINKING_FUNDS in lib/budget-methods/defaults.ts (the
 *  server's analytics allowlist) — keep in lockstep. */
const SUGGESTED_FUNDS = [
  "Car repair", "Home repair", "Travel", "Medical", "Clothing",
  "Gifts & holidays", "Back to school",
] as const;

type Step = 1 | 2 | 3 | 4;
const TOTAL_STEPS = 4;

interface BillDraft {
  key: string;
  merchantName: string;
  cents: number | null;
  dueDay: string; // free text 1–31, empty = unknown
}

interface FundDraft {
  key: string;
  name: string;
  monthlyCents: number | null;
  annualTargetCents: number | null;
}

/**
 * /onboarding/three-buckets — the three-bucket method's setup flow (mobile
 * mirror of PlanAheadFlow.tsx on web): confirm detected fixed bills →
 * day-to-day budget → sinking funds → income + summary → complete. The
 * connect-accounts screen already happened earlier in mobile onboarding
 * (or the user predates it), so the flow starts at fixed bills.
 * Methodology-neutral copy only — never the trademarked method name.
 */
export default function PlanAheadFlowScreen() {
  const toast = useToast();
  const finish = useFinishMethodSetup();
  const [step, setStep] = useState<Step>(1);

  // ── Step 1: fixed bills ──
  const detected = useQuery({
    queryKey: queryKeys.budgetMethod.detectedFixedBills,
    queryFn: api.budgetMethod.planAhead.detectedFixedBills,
    staleTime: 5 * 60 * 1000,
  });
  const [bills, setBills] = useState<BillDraft[] | null>(null);
  useEffect(() => {
    if (bills !== null || !detected.data) return;
    setBills(
      detected.data.bills.map((b) => ({
        key: b.id,
        merchantName: b.merchantName,
        cents: b.amountCents,
        dueDay: b.inferredDueDay ? String(b.inferredDueDay) : "",
      })),
    );
  }, [bills, detected.data]);

  const saveBills = useMutation({
    mutationFn: (draft: BillDraft[]) =>
      api.budgetMethod.planAhead.saveFixedBills(
        draft
          .filter((b) => b.merchantName.trim().length > 0 && (b.cents ?? 0) > 0)
          .map((b) => {
            const day = parseInt(b.dueDay, 10);
            return {
              merchantName: b.merchantName.trim(),
              amountCents: b.cents ?? 0,
              dueDay: Number.isInteger(day) && day >= 1 && day <= 31 ? day : null,
            };
          }),
      ),
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      trackEvent("onboarding_step_completed", { step: "plan-ahead-fixed-bills" });
      setStep(2);
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  // ── Step 2: day-to-day budget ──
  const average = useQuery({
    queryKey: queryKeys.budgetMethod.daytodayAverage,
    queryFn: api.budgetMethod.planAhead.daytodayAverage,
    staleTime: 5 * 60 * 1000,
    enabled: step >= 2,
  });
  const [daytodayCents, setDaytodayCents] = useState<number | null>(null);
  useEffect(() => {
    if (daytodayCents !== null || !average.data) return;
    // Round the 3-month average up to the nearest $25 as the editable default.
    if (average.data.averageCents > 0) {
      setDaytodayCents(Math.ceil(average.data.averageCents / 25_00) * 25_00);
    }
  }, [daytodayCents, average.data]);

  const saveDaytoday = useMutation({
    mutationFn: (cents: number) => api.budgetMethod.planAhead.saveDaytodayBudget(cents),
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      trackEvent("onboarding_step_completed", { step: "plan-ahead-daytoday" });
      setStep(3);
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  // ── Step 3: sinking funds ──
  const [funds, setFunds] = useState<FundDraft[]>([]);
  const saveFunds = useMutation({
    mutationFn: (draft: FundDraft[]) =>
      api.budgetMethod.planAhead.saveSinkingFunds(
        draft
          .filter((f) => f.name.trim().length > 0 && (f.monthlyCents ?? 0) > 0)
          .map((f) => ({
            name: f.name.trim(),
            monthlyContributionCents: f.monthlyCents ?? 0,
            annualTargetCents: f.annualTargetCents ?? (f.monthlyCents ?? 0) * 12,
          })),
      ),
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      trackEvent("onboarding_step_completed", { step: "plan-ahead-sinking-funds" });
      setStep(4);
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  // ── Step 4: income + summary + complete ──
  const summary = useQuery({
    queryKey: queryKeys.budgetMethod.planAheadSummary,
    queryFn: api.budgetMethod.planAhead.summary,
    enabled: step === 4,
  });
  const [incomeCents, setIncomeCents] = useState<number | null>(null);
  useEffect(() => {
    if (incomeCents !== null || !summary.data) return;
    if (summary.data.monthlyIncomeCents !== null) setIncomeCents(summary.data.monthlyIncomeCents);
  }, [incomeCents, summary.data]);

  const saveIncome = useMutation({
    mutationFn: (cents: number) => api.budgetMethod.planAhead.saveIncome(cents),
    onSuccess: () => void summary.refetch(),
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const complete = useMutation({
    mutationFn: () => api.budgetMethod.planAhead.complete(),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      trackEvent("onboarding_step_completed", { step: "plan-ahead-complete" });
      finish();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  // ── Render per step ──

  if (step === 1) {
    if (detected.isError) {
      return (
        <Screen>
          <ErrorState onRetry={() => void detected.refetch()} />
        </Screen>
      );
    }
    return (
      <Screen keyboardAware>
        <FlowHeader
          step={1}
          totalSteps={TOTAL_STEPS}
          title="Confirm your fixed bills"
          subtitle="Recurring charges we spotted in your accounts. Adjust anything that looks off — these fill your first bucket."
        />
        <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 16, paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
          {bills === null ? (
            <>{[0, 1, 2, 3].map((i) => <SkeletonRow key={i} />)}</>
          ) : (
            <>
              {bills.length === 0 ? (
                <Text className="font-sans text-sm text-muted-foreground">
                  No recurring bills detected yet — add the ones you know about.
                </Text>
              ) : null}
              {bills.map((b, index) => (
                <View key={b.key} className="mb-3 rounded-2xl border border-border bg-surface p-3">
                  <View className="flex-row items-center gap-2">
                    <View className="flex-1">
                      <Input
                        value={b.merchantName}
                        placeholder="Bill name"
                        onChangeText={(merchantName) =>
                          setBills((prev) => prev ? prev.map((r, i) => (i === index ? { ...r, merchantName } : r)) : prev)
                        }
                        accessibilityLabel="Bill name"
                      />
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Remove ${b.merchantName || "bill"}`}
                      onPress={() => setBills((prev) => prev ? prev.filter((_, i) => i !== index) : prev)}
                      className="items-center justify-center active:opacity-70"
                      style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET }}
                    >
                      <Text className="font-sans text-lg text-muted-foreground">✕</Text>
                    </Pressable>
                  </View>
                  <View className="mt-2 flex-row items-center gap-2">
                    <View className="flex-1">
                      <CurrencyInput
                        valueCents={b.cents}
                        onChangeCents={(cents) =>
                          setBills((prev) => prev ? prev.map((r, i) => (i === index ? { ...r, cents } : r)) : prev)
                        }
                        accessibilityLabel={`${b.merchantName || "Bill"} monthly amount`}
                      />
                    </View>
                    <View style={{ width: 110 }}>
                      <Input
                        value={b.dueDay}
                        placeholder="Due day"
                        keyboardType="number-pad"
                        maxLength={2}
                        onChangeText={(dueDay) =>
                          setBills((prev) => prev ? prev.map((r, i) => (i === index ? { ...r, dueDay } : r)) : prev)
                        }
                        accessibilityLabel={`${b.merchantName || "Bill"} due day of month`}
                      />
                    </View>
                  </View>
                </View>
              ))}
              <Pressable
                accessibilityRole="button"
                onPress={() =>
                  setBills((prev) => [
                    ...(prev ?? []),
                    { key: `new-${Date.now()}`, merchantName: "", cents: null, dueDay: "" },
                  ])
                }
                className="items-center justify-center rounded-2xl border border-dashed border-border active:opacity-70"
                style={{ minHeight: MIN_TOUCH_TARGET }}
              >
                <Text className="font-sans text-sm font-semibold text-primary">＋ Add a bill</Text>
              </Pressable>
            </>
          )}
        </ScrollView>
        <View className="px-6 pb-6">
          <Button
            size="lg"
            loading={saveBills.isPending}
            disabled={bills === null}
            onPress={() => bills && saveBills.mutate(bills)}
          >
            These are my fixed bills →
          </Button>
        </View>
      </Screen>
    );
  }

  if (step === 2) {
    return (
      <Screen keyboardAware>
        <FlowHeader
          step={2}
          totalSteps={TOTAL_STEPS}
          title="Set your day-to-day budget"
          subtitle="One number for everyday spending — groceries, gas, fun. No category tracking needed."
          onBack={() => setStep(1)}
        />
        <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 16, paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
          {average.data && average.data.averageCents > 0 ? (
            <View className="mb-4 rounded-2xl bg-surface p-4" style={{ borderWidth: 1, borderColor: colors.border }}>
              <Text className="font-sans text-xs text-muted-foreground">
                Your recent day-to-day spending
              </Text>
              <Text className="mt-1 font-sans text-xl font-bold text-foreground">
                {formatCurrency(average.data.averageCents, { compact: true })}/month average
              </Text>
              <View className="mt-2 gap-1">
                {average.data.monthBreakdown.map((m) => (
                  <Text key={m.month} className="font-sans text-xs text-muted-foreground">
                    {monthLabel(m.month.slice(0, 7))} · {formatCurrency(m.spentCents, { compact: true })}
                  </Text>
                ))}
              </View>
            </View>
          ) : null}
          <CurrencyInput
            valueCents={daytodayCents}
            onChangeCents={setDaytodayCents}
            accessibilityLabel="Monthly day-to-day budget"
          />
        </ScrollView>
        <View className="px-6 pb-6">
          <Button
            size="lg"
            loading={saveDaytoday.isPending}
            disabled={daytodayCents === null || daytodayCents <= 0}
            onPress={() => daytodayCents !== null && saveDaytoday.mutate(daytodayCents)}
          >
            That&apos;s my number →
          </Button>
        </View>
      </Screen>
    );
  }

  if (step === 3) {
    const usedNames = new Set(funds.map((f) => f.name));
    return (
      <Screen keyboardAware>
        <FlowHeader
          step={3}
          totalSteps={TOTAL_STEPS}
          title="Save ahead for big expenses"
          subtitle="Set a little aside each month so irregular costs never wreck a month. Skip any that don't apply."
          onBack={() => setStep(2)}
        />
        <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 16, paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
          <View className="mb-4 flex-row flex-wrap gap-2">
            {SUGGESTED_FUNDS.filter((name) => !usedNames.has(name)).map((name) => (
              <Pressable
                key={name}
                accessibilityRole="button"
                onPress={() =>
                  setFunds((prev) => [
                    ...prev,
                    { key: `${name}-${Date.now()}`, name, monthlyCents: null, annualTargetCents: null },
                  ])
                }
                className="rounded-full border border-border bg-surface px-3 py-2 active:opacity-70"
                style={{ minHeight: 36 }}
              >
                <Text className="font-sans text-sm text-foreground">＋ {name}</Text>
              </Pressable>
            ))}
          </View>
          {funds.map((f, index) => (
            <View key={f.key} className="mb-3 rounded-2xl border border-border bg-surface p-3">
              <View className="flex-row items-center gap-2">
                <View className="flex-1">
                  <Input
                    value={f.name}
                    placeholder="Fund name"
                    onChangeText={(name) =>
                      setFunds((prev) => prev.map((r, i) => (i === index ? { ...r, name } : r)))
                    }
                    accessibilityLabel="Sinking fund name"
                  />
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${f.name || "fund"}`}
                  onPress={() => setFunds((prev) => prev.filter((_, i) => i !== index))}
                  className="items-center justify-center active:opacity-70"
                  style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET }}
                >
                  <Text className="font-sans text-lg text-muted-foreground">✕</Text>
                </Pressable>
              </View>
              <View className="mt-2 flex-row items-center gap-2">
                <View className="flex-1">
                  <CurrencyInput
                    valueCents={f.monthlyCents}
                    onChangeCents={(monthlyCents) =>
                      setFunds((prev) => prev.map((r, i) => (i === index ? { ...r, monthlyCents } : r)))
                    }
                    accessibilityLabel={`${f.name || "Fund"} monthly amount`}
                  />
                </View>
                <Text className="font-sans text-xs text-muted-foreground">/month</Text>
              </View>
              {(f.monthlyCents ?? 0) > 0 ? (
                <Text className="mt-1 font-sans text-xs text-muted-foreground">
                  ≈ {formatCurrency((f.monthlyCents ?? 0) * 12, { compact: true })}/year
                </Text>
              ) : null}
            </View>
          ))}
          <Pressable
            accessibilityRole="button"
            onPress={() =>
              setFunds((prev) => [
                ...prev,
                { key: `custom-${Date.now()}`, name: "", monthlyCents: null, annualTargetCents: null },
              ])
            }
            className="items-center justify-center rounded-2xl border border-dashed border-border active:opacity-70"
            style={{ minHeight: MIN_TOUCH_TARGET }}
          >
            <Text className="font-sans text-sm font-semibold text-primary">＋ Add my own</Text>
          </Pressable>
        </ScrollView>
        <View className="px-6 pb-6">
          <Button size="lg" loading={saveFunds.isPending} onPress={() => saveFunds.mutate(funds)}>
            {funds.some((f) => (f.monthlyCents ?? 0) > 0) ? "Save these funds →" : "Skip for now →"}
          </Button>
        </View>
      </Screen>
    );
  }

  // Step 4 — income + summary
  const s = summary.data;
  const summaryRows: { label: string; cents: number; color: string }[] = s
    ? [
        { label: "Fixed Bills", cents: s.fixedTotalCents, color: methodColors.bucketFixed },
        { label: "Day-to-Day", cents: s.daytodayBudgetCents, color: methodColors.bucketDaytoday },
        { label: "Saved for Big Expenses", cents: s.sinkingTotalCents, color: methodColors.bucketSinking },
      ]
    : [];
  return (
    <Screen keyboardAware>
      <FlowHeader
        step={4}
        totalSteps={TOTAL_STEPS}
        title="Your plan at a glance"
        subtitle="Add your take-home income to see how the three buckets split it."
        onBack={() => setStep(3)}
      />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 16, paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
        <Text className="mb-1 font-sans text-xs text-muted-foreground">Monthly take-home income</Text>
        <View className="flex-row items-center gap-2">
          <View className="flex-1">
            <CurrencyInput
              valueCents={incomeCents}
              onChangeCents={setIncomeCents}
              editable={summary.data?.incomeSyncedFromProfile !== true}
              accessibilityLabel="Monthly take-home income"
            />
          </View>
          {summary.data?.incomeSyncedFromProfile !== true ? (
            <Button
              variant="secondary"
              size="sm"
              loading={saveIncome.isPending}
              disabled={incomeCents === null || incomeCents <= 0}
              onPress={() => incomeCents !== null && saveIncome.mutate(incomeCents)}
            >
              Update
            </Button>
          ) : null}
        </View>
        {summary.data?.incomeSyncedFromProfile === true ? (
          <Text className="mt-2 font-sans text-xs text-muted-foreground">
            Synced from the take-home income on your profile — for households,
            everyone&apos;s take-home combined. To change it, update your profile in
            Settings.
          </Text>
        ) : null}

        {summary.isLoading ? (
          <View className="mt-4">{[0, 1, 2].map((i) => <SkeletonRow key={i} />)}</View>
        ) : s ? (
          <View className="mt-4 gap-2">
            {summaryRows.map((row) => (
              <View
                key={row.label}
                className="flex-row items-center justify-between rounded-2xl bg-surface p-4"
                style={{ borderLeftWidth: 4, borderLeftColor: row.color, borderWidth: 1, borderColor: colors.border }}
              >
                <Text className="font-sans text-sm font-medium text-foreground">{row.label}</Text>
                <Text className="font-sans text-base font-bold text-foreground">
                  {formatCurrency(row.cents, { compact: true })}/mo
                </Text>
              </View>
            ))}
            {s.remainderCents !== null ? (
              <View className="rounded-2xl p-4" style={{ backgroundColor: colors.muted }}>
                <Text className="font-sans text-sm text-foreground">
                  {s.remainderCents >= 0
                    ? `${formatCurrency(s.remainderCents, { compact: true })} of income left over each month`
                    : `Plan is ${formatCurrency(Math.abs(s.remainderCents), { compact: true })} over your income — trim a bucket or revisit your numbers`}
                </Text>
              </View>
            ) : (
              <Text className="font-sans text-xs text-muted-foreground">
                Add your income above to see what&apos;s left over.
              </Text>
            )}
          </View>
        ) : null}
      </ScrollView>
      <View className="px-6 pb-6">
        <Button size="lg" loading={complete.isPending} onPress={() => complete.mutate()}>
          Finish setup 🎉
        </Button>
      </View>
    </Screen>
  );
}
