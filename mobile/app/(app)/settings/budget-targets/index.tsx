import { useEffect } from "react";
import { Pressable, ScrollView, Text } from "react-native";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { formatCurrency } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { Card, ErrorState, SkeletonRow } from "@/components/ui";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

function Row({ label, value, onPress }: { label: string; value?: string | null; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      className="flex-row items-center justify-between border-b border-border px-4 active:bg-muted"
      style={{ minHeight: MIN_TOUCH_TARGET + 6, backgroundColor: colors.surface }}
    >
      <Text className="flex-1 font-sans text-base" style={{ color: colors.foreground }}>
        {label}
      </Text>
      {value !== undefined ? (
        <Text className="font-sans text-sm text-muted-foreground" numberOfLines={1}>
          {value ?? "—"}
        </Text>
      ) : null}
      <Text className="ml-2 font-sans text-lg text-muted-foreground">›</Text>
    </Pressable>
  );
}

/**
 * Settings → Budget targets (Gap 13): method-aware index. Each row opens the
 * matching editor screen. Custom shows the coach-managed message; PYF
 * redirects to the Budget tab, where the owner edits the savings target inline
 * on the Pay Yourself First dashboard (web parity — PYF has no per-category
 * targets); household partners get a read-only notice.
 */
export default function BudgetTargetsScreen() {
  const router = useRouter();
  const state = useQuery({
    queryKey: queryKeys.budgetMethod.targets,
    queryFn: api.budgetMethod.targets.state,
    staleTime: 30 * 1000,
  });
  const s = state.data;

  // PYF's one editable number (savings target) is edited inline on the
  // Pay Yourself First dashboard (Budget tab) — there are no per-category
  // targets to list here.
  useEffect(() => {
    if (s?.method === "pay_yourself_first") {
      router.replace("/(app)/budget");
    }
  }, [s?.method, router]);

  if (state.isError) {
    return (
      <Screen>
        <Header title="Budget Targets" />
        <ErrorState onRetry={() => void state.refetch()} />
      </Screen>
    );
  }

  return (
    <Screen>
      <Header title="Budget Targets" />
      <ScrollView contentContainerStyle={{ paddingBottom: 32 }}>
        {!s ? (
          <Card style={{ marginHorizontal: 16 }}>{[0, 1, 2].map((i) => <SkeletonRow key={i} />)}</Card>
        ) : s.isPartnerView ? (
          <Card style={{ marginHorizontal: 16 }}>
            <Text className="font-sans text-sm text-foreground">
              Only {s.ownerName ?? "the household owner"} can edit budget targets. This is your
              household&apos;s shared budget — changes show up for both of you automatically.
            </Text>
          </Card>
        ) : s.method === "custom" ? (
          <Card style={{ marginHorizontal: 16 }}>
            <Text className="font-sans text-sm text-foreground">
              Your coach manages your budget structure. Contact them to make changes.
            </Text>
          </Card>
        ) : !s.method || !s.setupComplete ? (
          <Card style={{ marginHorizontal: 16 }}>
            <Text className="font-sans text-sm text-foreground">
              Finish setting up your budget first — head to Budget method in Settings to continue.
            </Text>
          </Card>
        ) : (
          <>
            <Row
              label="Income"
              value={s.monthlyIncomeCents !== null ? formatCurrency(s.monthlyIncomeCents) : "Not set"}
              onPress={() => router.push("/(app)/settings/budget-targets/income")}
            />
            {s.method === "plan_ahead" ? (
              <>
                <Row
                  label="Day-to-Day Budget"
                  value={s.planAhead ? formatCurrency(s.planAhead.daytodayBudgetCents) : null}
                  onPress={() => router.push("/(app)/settings/budget-targets/three-buckets-daytoday")}
                />
                <Row
                  label="Fixed bills"
                  value={s.planAhead ? `${s.planAhead.fixedBills.length}` : null}
                  onPress={() => router.push("/(app)/settings/budget-targets/three-buckets-bills")}
                />
                <Row
                  label="Sinking funds"
                  value={s.planAhead ? `${s.planAhead.sinkingFunds.length}` : null}
                  onPress={() => router.push("/(app)/settings/budget-targets/three-buckets-funds")}
                />
              </>
            ) : null}
            {s.method === "fifty_thirty_twenty" ? (
              <>
                <Row
                  label="Percentage split"
                  value={
                    s.fiftyThirtyTwenty
                      ? `${s.fiftyThirtyTwenty.needsTargetPct}/${s.fiftyThirtyTwenty.wantsTargetPct}/${s.fiftyThirtyTwenty.savingsTargetPct}`
                      : null
                  }
                  onPress={() =>
                    router.push("/(app)/settings/budget-targets/fifty-thirty-twenty-percentages")
                  }
                />
                <Row
                  label="Category assignments"
                  value={s.fiftyThirtyTwenty ? `${s.fiftyThirtyTwenty.categories.length}` : null}
                  onPress={() =>
                    router.push("/(app)/settings/budget-targets/fifty-thirty-twenty-categories")
                  }
                />
              </>
            ) : null}
            {s.method === "zero_based" ? (
              <Row
                label="Categories"
                onPress={() => router.push("/(app)/settings/budget-targets/zero-based-categories")}
              />
            ) : null}
            {s.method === "envelope" ? (
              <Row
                label="Envelopes"
                value={s.envelope ? `${s.envelope.envelopes.length}` : null}
                onPress={() => router.push("/(app)/settings/budget-targets/envelopes")}
              />
            ) : null}
            {/* Category links (migration 0098) — which ledger category
                auto-assigns which bucket. Mapping-table methods only. */}
            {s.method === "zero_based" || s.method === "fifty_thirty_twenty" || s.method === "envelope" ? (
              <Row
                label="Category Links"
                onPress={() => router.push("/(app)/settings/budget-targets/category-links")}
              />
            ) : null}
          </>
        )}
        {/* Custom clients can't edit structure, but category links are their
            own categorization config — still manageable. */}
        {s && !s.isPartnerView && s.method === "custom" && s.setupComplete ? (
          <Row
            label="Category Links"
            onPress={() => router.push("/(app)/settings/budget-targets/category-links")}
          />
        ) : null}
      </ScrollView>
    </Screen>
  );
}
