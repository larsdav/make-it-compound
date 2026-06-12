import { Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { formatCurrency, type MethodLensResponse } from "@compound/shared";
import { api } from "../../lib/api";
import { queryKeys } from "../../constants/queryKeys";
import { Card } from "../ui";
import { colors, methodColors } from "../../constants/colors";

/**
 * Analytics method lens (mobile mirror of components/analytics/
 * MethodLensCard.tsx): current-month spending in the budget method's own
 * terms. Self-fetching (GET /api/analytics/method-lens); renders nothing
 * while loading, on error, or when the lens is null (zero-based/custom —
 * their method dashboards already itemize per bucket — or no completed
 * setup / older server).
 */

type Lens = NonNullable<MethodLensResponse["lens"]>;

function paceColor(actual: number, target: number | null): string {
  if (target === null || target <= 0) return colors.muted;
  const ratio = actual / target;
  if (ratio > 1) return methodColors.paceOver;
  if (ratio >= 0.8) return methodColors.paceWarn;
  return methodColors.paceOk;
}

function LensBar({ label, actualCents, targetCents, targetLabel }: {
  label: string;
  actualCents: number;
  targetCents: number | null;
  targetLabel: string;
}) {
  const pct = targetCents && targetCents > 0
    ? Math.min(100, Math.round((actualCents / targetCents) * 100))
    : 0;
  return (
    <View className="mt-3">
      <View className="flex-row items-center justify-between">
        <Text className="flex-1 pr-2 font-sans text-sm text-foreground" numberOfLines={1}>
          {label}
        </Text>
        <Text className="font-sans text-xs text-muted-foreground">
          <Text className="font-semibold text-foreground">{formatCurrency(actualCents, { compact: true })}</Text>
          {` of ${targetLabel}`}
        </Text>
      </View>
      <View className="mt-1 h-2 overflow-hidden rounded-full bg-muted">
        <View
          style={{
            height: "100%",
            width: `${Math.max(2, pct)}%`,
            backgroundColor: paceColor(actualCents, targetCents),
          }}
        />
      </View>
    </View>
  );
}

const BUCKET_LABELS = { needs: "Needs", wants: "Wants", savings: "Savings" } as const;

function LensBody({ lens }: { lens: Lens }) {
  return (
    <Card style={{ marginBottom: 12 }}>
      <Text className="font-sans text-sm font-semibold text-foreground">
        This month through your {lens.methodName} lens
      </Text>

      {lens.buckets?.map((b) => (
        <LensBar
          key={b.bucket}
          label={`${BUCKET_LABELS[b.bucket]} (${b.targetPct}%)`}
          actualCents={b.actualCents}
          targetCents={b.targetCents}
          targetLabel={
            b.targetCents !== null
              ? `${formatCurrency(b.targetCents, { compact: true })} target`
              : `${b.targetPct}% target`
          }
        />
      ))}
      {lens.buckets && (lens.unmappedCents ?? 0) > 0 ? (
        <Text className="mt-2 font-sans text-xs text-muted-foreground">
          {formatCurrency(lens.unmappedCents ?? 0, { compact: true })} isn&apos;t sorted into a
          bucket yet.
        </Text>
      ) : null}

      {lens.planAhead ? (
        <>
          <LensBar
            label="Fixed bills"
            actualCents={lens.planAhead.fixedActualCents}
            targetCents={lens.planAhead.fixedBudgetCents}
            targetLabel={`${formatCurrency(lens.planAhead.fixedBudgetCents, { compact: true })} planned`}
          />
          <LensBar
            label="Day-to-day spending"
            actualCents={lens.planAhead.daytodayActualCents}
            targetCents={lens.planAhead.daytodayBudgetCents}
            targetLabel={`${formatCurrency(lens.planAhead.daytodayBudgetCents, { compact: true })} planned`}
          />
          <Text className="mt-2 font-sans text-xs text-muted-foreground">
            Plus {formatCurrency(lens.planAhead.sinkingBudgetCents, { compact: true })}/month for
            sinking funds.
          </Text>
        </>
      ) : null}

      {lens.payYourselfFirst ? (
        <>
          <LensBar
            label="Spending"
            actualCents={lens.payYourselfFirst.spentCents}
            targetCents={lens.payYourselfFirst.availableToSpendCents}
            targetLabel={`${formatCurrency(lens.payYourselfFirst.availableToSpendCents, { compact: true })} available`}
          />
          <Text className="mt-2 font-sans text-xs text-muted-foreground">
            Savings come out first — {formatCurrency(lens.payYourselfFirst.savingsTargetCents, { compact: true })}/month —
            and the rest is yours to spend without category tracking.
          </Text>
        </>
      ) : null}
    </Card>
  );
}

export function MethodLensCard() {
  const lens = useQuery({
    queryKey: queryKeys.budgetMethod.methodLens,
    queryFn: api.budgetMethod.methodLens,
    staleTime: 10 * 60 * 1000,
  });

  // Enhancement-only: never block analytics on the lens (loading/error/null
  // all render nothing — the generic charts are the page).
  if (!lens.data?.lens) return null;
  return <LensBody lens={lens.data.lens} />;
}
