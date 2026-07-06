import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatCurrency, type FiftyThirtyTwentyBucketWire } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { useFinishMethodSetup } from "@/hooks/useFinishMethodSetup";
import { trackEvent } from "@/lib/analytics";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { FlowHeader } from "@/components/onboarding/FlowHeader";
import { Button, CurrencyInput, ErrorState, Input, SkeletonRow, useToast } from "@/components/ui";
import { colors, methodColors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

const BUCKETS = ["needs", "wants", "savings"] as const;
type Bucket = (typeof BUCKETS)[number];

const BUCKET_LABEL: Record<Bucket, string> = {
  needs: "Needs",
  wants: "Wants",
  savings: "Savings",
};
const BUCKET_HINT: Record<Bucket, string> = {
  needs:   "Housing, utilities, groceries, transportation, minimum debt payments.",
  wants:   "Dining out, entertainment, hobbies, non-essential shopping.",
  savings: "Emergency fund, retirement, debt payoff beyond minimums.",
};
function bucketColor(bucket: Bucket): string {
  // Semantic per-bucket accents (web parity) — NOT the three-bucket palette.
  if (bucket === "needs") return methodColors.needs;
  if (bucket === "wants") return methodColors.wants;
  return methodColors.savings;
}

/** Same preset splits the web flow offers. */
const PRESETS: { label: string; needs: number; wants: number; savings: number }[] = [
  { label: "Classic 50/30/20",          needs: 50, wants: 30, savings: 20 },
  { label: "Aggressive Saver 60/20/20", needs: 60, wants: 20, savings: 20 },
  { label: "Debt Focus 50/20/30",       needs: 50, wants: 20, savings: 30 },
];

/** Mirrors DEFAULT_CATEGORIES in FiftyThirtyTwentyFlow.tsx (web). */
const DEFAULT_CATEGORIES: Record<Bucket, string[]> = {
  needs: [
    "Rent", "Mortgage", "Utilities", "Groceries", "Gas", "Insurance",
    "Minimum debt payments", "Health insurance",
  ],
  wants: [
    "Dining out", "Entertainment", "Subscriptions", "Hobbies", "Travel",
    "Clothing", "Gifts",
  ],
  savings: [
    "Emergency fund", "Retirement contribution", "Investment",
    "Extra debt payment", "Goal savings",
  ],
};

interface CategoryDraft {
  key: string;
  name: string;
  bucket: Bucket;
}

function defaultCategoryDrafts(): CategoryDraft[] {
  return BUCKETS.flatMap((bucket) =>
    DEFAULT_CATEGORIES[bucket].map((name) => ({ key: `${bucket}:${name}`, name, bucket })),
  );
}

type Step = 1 | 2 | 3 | 4;
const TOTAL_STEPS = 4;
const PCT_STEP = 5;

/**
 * /onboarding/fifty-thirty-twenty — mobile mirror of the web
 * FiftyThirtyTwentyFlow: income → percentages (INTEGERS summing to exactly
 * 100 — float math at the API boundary is forbidden) → category examples →
 * review + complete. Dollar targets are server-derived from income × pct at
 * read time — this screen only previews them.
 */
export default function FiftyThirtyTwentyFlowScreen() {
  const toast = useToast();
  const finish = useFinishMethodSetup();
  const [step, setStep] = useState<Step>(1);
  const [incomeCents, setIncomeCents] = useState<number | null>(null);
  const [pcts, setPcts] = useState<Record<Bucket, number>>({ needs: 50, wants: 30, savings: 20 });
  const [drafts, setDrafts] = useState<CategoryDraft[]>(defaultCategoryDrafts);
  const [resumed, setResumed] = useState(false);

  // Resume: restore saved income/percentages/categories over the defaults.
  const setupState = useQuery({
    queryKey: queryKeys.budgetMethod.fiftyThirtyTwentySetupState,
    queryFn: api.budgetMethod.fiftyThirtyTwenty.setupState,
    staleTime: 0,
  });
  useEffect(() => {
    if (resumed || !setupState.data) return;
    setResumed(true);
    const d = setupState.data;
    if (d.monthlyIncomeCents !== null) setIncomeCents(d.monthlyIncomeCents);
    // Income is read-only when synced from the (household-summed) profile
    // take-home — skip the income step (mirrors the web flow) so a synced user
    // is never stranded on a non-editable field.
    if (d.incomeSyncedFromProfile && d.monthlyIncomeCents !== null && d.monthlyIncomeCents > 0) {
      setStep(2);
    }
    if (d.needsTargetPct + d.wantsTargetPct + d.savingsTargetPct === 100) {
      setPcts({ needs: d.needsTargetPct, wants: d.wantsTargetPct, savings: d.savingsTargetPct });
    }
    if (d.categories.length > 0) {
      setDrafts(
        [...d.categories]
          .sort((a, b) => a.sortOrder - b.sortOrder)
          .map((c, i) => ({ key: `saved-${i}-${c.bucket}:${c.name}`, name: c.name, bucket: c.bucket })),
      );
    }
  }, [resumed, setupState.data]);

  const sum = pcts.needs + pcts.wants + pcts.savings;

  const saveIncome = useMutation({
    mutationFn: (cents: number) => api.budgetMethod.fiftyThirtyTwenty.saveIncome(cents),
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      trackEvent("onboarding_step_completed", { step: "fifty-thirty-twenty-income" });
      setStep(2);
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const savePercentages = useMutation({
    mutationFn: () =>
      api.budgetMethod.fiftyThirtyTwenty.savePercentages(pcts.needs, pcts.wants, pcts.savings),
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      trackEvent("onboarding_step_completed", { step: "fifty-thirty-twenty-percentages" });
      setStep(3);
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const saveCategories = useMutation({
    mutationFn: () =>
      api.budgetMethod.fiftyThirtyTwenty.saveCategories(
        drafts
          .filter((d) => d.name.trim().length > 0)
          .map((d, i) => ({
            bucket: d.bucket as FiftyThirtyTwentyBucketWire,
            name: d.name.trim(),
            sortOrder: i,
          })),
      ),
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      trackEvent("onboarding_step_completed", { step: "fifty-thirty-twenty-categories" });
      setStep(4);
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const complete = useMutation({
    mutationFn: () => api.budgetMethod.fiftyThirtyTwenty.complete(),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      trackEvent("onboarding_step_completed", { step: "fifty-thirty-twenty-complete" });
      finish();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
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
          subtitle="Your take-home pay — we'll split it into needs, wants, and savings."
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
            Set my split →
          </Button>
        </View>
      </Screen>
    );
  }

  if (step === 2) {
    return (
      <Screen>
        <FlowHeader
          step={2}
          totalSteps={TOTAL_STEPS}
          title="Set your split"
          subtitle="The classic rule is 50/30/20 — adjust it to fit your life. The three must add up to exactly 100%."
          onBack={() => setStep(1)}
        />
        <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 16, paddingBottom: 24 }}>
          <View className="mb-4 flex-row flex-wrap gap-2">
            {PRESETS.map((p) => {
              const active = p.needs === pcts.needs && p.wants === pcts.wants && p.savings === pcts.savings;
              return (
                <Pressable
                  key={p.label}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => setPcts({ needs: p.needs, wants: p.wants, savings: p.savings })}
                  className="rounded-full border px-3 py-2 active:opacity-70"
                  style={{
                    minHeight: 36,
                    borderColor: active ? colors.primary : colors.border,
                    backgroundColor: active ? colors.primary : colors.surface,
                  }}
                >
                  <Text
                    className="font-sans text-sm font-medium"
                    style={{ color: active ? colors.onPrimary : colors.foreground }}
                  >
                    {p.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {BUCKETS.map((bucket) => {
            const accent = bucketColor(bucket);
            const targetCents =
              incomeCents !== null ? Math.round((incomeCents * pcts[bucket]) / 100) : null;
            return (
              <View
                key={bucket}
                className="mb-3 rounded-2xl border bg-surface p-4"
                style={{ borderColor: colors.border, borderLeftWidth: 4, borderLeftColor: accent }}
              >
                <View className="flex-row items-center justify-between">
                  <Text className="font-sans text-base font-bold text-foreground">
                    {BUCKET_LABEL[bucket]}
                  </Text>
                  <View className="flex-row items-center gap-3">
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Decrease ${BUCKET_LABEL[bucket]} percentage`}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        setPcts((prev) => ({ ...prev, [bucket]: Math.max(0, prev[bucket] - PCT_STEP) }));
                      }}
                      className="items-center justify-center rounded-full border border-border active:opacity-70"
                      style={{ width: MIN_TOUCH_TARGET, height: MIN_TOUCH_TARGET }}
                    >
                      <Text className="font-sans text-xl text-foreground">−</Text>
                    </Pressable>
                    <Text className="font-sans text-xl font-bold text-foreground" style={{ minWidth: 52, textAlign: "center" }}>
                      {pcts[bucket]}%
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Increase ${BUCKET_LABEL[bucket]} percentage`}
                      onPress={() => {
                        void Haptics.selectionAsync();
                        setPcts((prev) => ({ ...prev, [bucket]: Math.min(100, prev[bucket] + PCT_STEP) }));
                      }}
                      className="items-center justify-center rounded-full border border-border active:opacity-70"
                      style={{ width: MIN_TOUCH_TARGET, height: MIN_TOUCH_TARGET }}
                    >
                      <Text className="font-sans text-xl text-foreground">＋</Text>
                    </Pressable>
                  </View>
                </View>
                <Text className="mt-1 font-sans text-xs text-muted-foreground">{BUCKET_HINT[bucket]}</Text>
                {targetCents !== null ? (
                  <Text className="mt-1 font-sans text-sm font-semibold" style={{ color: accent }}>
                    {formatCurrency(targetCents, { compact: true })}/month
                  </Text>
                ) : null}
              </View>
            );
          })}

          <Text
            className="font-sans text-sm font-bold"
            style={{ color: sum === 100 ? colors.success : colors.danger }}
          >
            {sum === 100 ? "Adds up to 100% ✓" : `Adds up to ${sum}% — needs to be exactly 100%`}
          </Text>
        </ScrollView>
        <View className="px-6 pb-6">
          <Button
            size="lg"
            loading={savePercentages.isPending}
            disabled={sum !== 100}
            onPress={() => savePercentages.mutate()}
          >
            Lock in my split →
          </Button>
        </View>
      </Screen>
    );
  }

  if (step === 3) {
    return (
      <Screen keyboardAware>
        <FlowHeader
          step={3}
          totalSteps={TOTAL_STEPS}
          title="Confirm your examples"
          subtitle="These teach Compound how to sort your spending into the three buckets automatically."
          onBack={() => setStep(2)}
        />
        <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 16, paddingBottom: 24 }} keyboardShouldPersistTaps="handled">
          {BUCKETS.map((bucket) => (
            <View key={bucket} className="mb-4">
              <Text className="mb-2 font-sans text-xs font-bold uppercase tracking-widest" style={{ color: bucketColor(bucket) }}>
                {BUCKET_LABEL[bucket]} · {pcts[bucket]}%
              </Text>
              <View className="flex-row flex-wrap gap-2">
                {drafts
                  .map((d, index) => ({ d, index }))
                  .filter(({ d }) => d.bucket === bucket)
                  .map(({ d, index }) => (
                    <Pressable
                      key={d.key}
                      accessibilityRole="button"
                      accessibilityLabel={`Remove ${d.name}`}
                      onPress={() => setDrafts((prev) => prev.filter((_, i) => i !== index))}
                      className="flex-row items-center gap-1 rounded-full border border-border bg-surface px-3 py-2 active:opacity-70"
                      style={{ minHeight: 36 }}
                    >
                      <Text className="font-sans text-sm text-foreground">{d.name}</Text>
                      <Text className="font-sans text-xs text-muted-foreground">✕</Text>
                    </Pressable>
                  ))}
              </View>
              <AddExampleRow
                onAdd={(name) =>
                  setDrafts((prev) => [...prev, { key: `${bucket}:${name}-${Date.now()}`, name, bucket }])
                }
              />
            </View>
          ))}
        </ScrollView>
        <View className="px-6 pb-6">
          <Button
            size="lg"
            loading={saveCategories.isPending}
            disabled={drafts.length === 0}
            onPress={() => saveCategories.mutate()}
          >
            These look right →
          </Button>
        </View>
      </Screen>
    );
  }

  // Step 4 — review + complete
  return (
    <Screen>
      <FlowHeader
        step={4}
        totalSteps={TOTAL_STEPS}
        title="Review your plan"
        subtitle={
          incomeCents !== null
            ? `${formatCurrency(incomeCents, { compact: true })} a month, split ${pcts.needs}/${pcts.wants}/${pcts.savings} across needs, wants, and savings.`
            : `Income split ${pcts.needs}/${pcts.wants}/${pcts.savings} across needs, wants, and savings.`
        }
        onBack={() => setStep(3)}
      />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 24, paddingTop: 16, paddingBottom: 24 }}>
        {BUCKETS.map((bucket) => {
          const accent = bucketColor(bucket);
          const targetCents =
            incomeCents !== null ? Math.round((incomeCents * pcts[bucket]) / 100) : null;
          return (
            <View
              key={bucket}
              className="mb-3 rounded-2xl border bg-surface p-4"
              style={{ borderColor: colors.border, borderLeftWidth: 4, borderLeftColor: accent }}
            >
              <View className="flex-row items-center justify-between">
                <Text className="font-sans text-base font-bold text-foreground">
                  {BUCKET_LABEL[bucket]} · {pcts[bucket]}%
                </Text>
                {targetCents !== null ? (
                  <Text className="font-sans text-base font-bold" style={{ color: accent }}>
                    {formatCurrency(targetCents, { compact: true })}/mo
                  </Text>
                ) : null}
              </View>
              <Text className="mt-1 font-sans text-xs text-muted-foreground" numberOfLines={2}>
                {drafts.filter((d) => d.bucket === bucket).map((d) => d.name).join(" · ")}
              </Text>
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

/** Inline "+ add example" row that expands to a name input. */
function AddExampleRow({ onAdd }: { onAdd: (name: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");

  if (!editing) {
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => setEditing(true)}
        className="mt-2 items-start justify-center active:opacity-70"
        style={{ minHeight: 36 }}
      >
        <Text className="font-sans text-sm font-semibold text-primary">＋ Add example</Text>
      </Pressable>
    );
  }
  return (
    <View className="mt-2 flex-row items-center gap-2">
      <View className="flex-1">
        <Input
          value={name}
          autoFocus
          placeholder="Example (e.g. Daycare)"
          onChangeText={setName}
          onSubmitEditing={() => {
            if (name.trim()) onAdd(name.trim());
            setName("");
            setEditing(false);
          }}
          accessibilityLabel="New example name"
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
