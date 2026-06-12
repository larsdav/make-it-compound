import { Text, View } from "react-native";
import { formatCurrency, type ClientBudgetSummaryResponse } from "@compound/shared";
import { Badge } from "./Badge";
import { colors, customRampColors, methodColors } from "../../constants/colors";
import { METHOD_LABEL } from "../../constants/budgetMethods";

export interface ClientMethodSummaryProps {
  summary: ClientBudgetSummaryResponse;
}

function MiniBar({ segments }: { segments: { cents: number; color: string }[] }) {
  const total = segments.reduce((sum, s) => sum + Math.max(0, s.cents), 0);
  if (total <= 0) return null;
  return (
    <View className="mt-1.5 h-2 flex-row overflow-hidden rounded-full" style={{ backgroundColor: colors.muted }}>
      {segments.map((s, i) =>
        s.cents > 0 ? (
          <View key={i} style={{ flex: s.cents / total, backgroundColor: s.color }} />
        ) : null,
      )}
    </View>
  );
}

/**
 * Method-aware budget rollup on the coach client card — one compact variant
 * per method (mirror of the web ClientsTable's method cells). Renders
 * nothing when the roster row predates the server deploy (no budgetSummary);
 * an incomplete setup shows the awaiting-setup badge regardless of method.
 */
export function ClientMethodSummary({ summary }: ClientMethodSummaryProps) {
  if (!summary.setupComplete || summary.method === null) {
    return (
      <View className="mt-1.5 flex-row">
        <Badge
          label={summary.status === "in_progress" ? "Budget setup in progress" : "Awaiting budget setup"}
          variant="warning"
        />
      </View>
    );
  }

  const methodLabel = METHOD_LABEL[summary.method];

  if (summary.method === "plan_ahead" && summary.planAhead) {
    const p = summary.planAhead;
    // The method's own three-bucket palette: teal fixed / amber day-to-day /
    // coral sinking.
    return (
      <View className="mt-1.5">
        <Text className="font-sans text-xs text-muted-foreground">
          {methodLabel} · day-to-day{" "}
          <Text style={{ color: p.daytodayActualCents > p.daytodayBudgetCents ? colors.danger : colors.foreground }}>
            {formatCurrency(p.daytodayActualCents, { compact: true })}
          </Text>{" "}
          of {formatCurrency(p.daytodayBudgetCents, { compact: true })}
        </Text>
        <MiniBar
          segments={[
            { cents: p.fixedTotalCents, color: methodColors.bucketFixed },
            { cents: p.daytodayBudgetCents, color: methodColors.bucketDaytoday },
            { cents: p.sinkingTotalCents, color: methodColors.bucketSinking },
            { cents: Math.max(0, p.remainderCents ?? 0), color: colors.muted },
          ]}
        />
      </View>
    );
  }

  if (summary.method === "zero_based" && summary.zeroBased) {
    const z = summary.zeroBased;
    return (
      <View className="mt-1.5">
        <Text className="font-sans text-xs text-muted-foreground">
          {methodLabel} · {z.categoryCount} categories
          {z.categoriesOverBudget > 0 ? (
            <Text style={{ color: colors.danger }}> · {z.categoriesOverBudget} over budget</Text>
          ) : (
            " · on plan"
          )}
        </Text>
        {z.largestOverrun ? (
          <Text className="font-sans text-xs" style={{ color: colors.danger }} numberOfLines={1}>
            {z.largestOverrun.name} over by {formatCurrency(z.largestOverrun.overCents, { compact: true })}
          </Text>
        ) : null}
      </View>
    );
  }

  if (summary.method === "fifty_thirty_twenty" && summary.fiftyThirtyTwenty) {
    const f = summary.fiftyThirtyTwenty;
    const fmt = (actual: number | null, target: number) =>
      actual === null ? `${target}%` : `${actual}/${target}%`;
    return (
      <View className="mt-1.5">
        <Text className="font-sans text-xs text-muted-foreground">
          {methodLabel} ·{" "}
          <Text style={{ color: methodColors.needs }}>{fmt(f.needsActualPct, f.needsTargetPct)}</Text> /{" "}
          <Text style={{ color: methodColors.wants }}>{fmt(f.wantsActualPct, f.wantsTargetPct)}</Text> /{" "}
          <Text style={{ color: methodColors.savings }}>{fmt(f.savingsActualPct, f.savingsTargetPct)}</Text>
          {f.mostOffTargetBucket ? ` · ${f.mostOffTargetBucket} off target` : ""}
        </Text>
      </View>
    );
  }

  if (summary.method === "pay_yourself_first" && summary.payYourselfFirst) {
    const p = summary.payYourselfFirst;
    const over = p.spentThisMonthCents > p.availableToSpendCents;
    return (
      <View className="mt-1.5">
        <Text className="font-sans text-xs text-muted-foreground" numberOfLines={1}>
          {methodLabel} · savings {formatCurrency(p.savingsTargetCents, { compact: true })}
          {p.savingsTransferDetected ? " ✓" : ""} ·{" "}
          <Text style={{ color: over ? colors.danger : colors.foreground }}>
            {formatCurrency(p.spentThisMonthCents, { compact: true })}
          </Text>{" "}
          of {formatCurrency(p.availableToSpendCents, { compact: true })}
          {p.flaggedTransactionsCount > 0 ? (
            <Text style={{ color: colors.warning }}> · ⚑ {p.flaggedTransactionsCount} flagged</Text>
          ) : null}
        </Text>
        <MiniBar
          segments={[
            { cents: Math.min(p.spentThisMonthCents, p.availableToSpendCents), color: over ? colors.danger : colors.success },
            { cents: Math.max(0, p.availableToSpendCents - p.spentThisMonthCents), color: colors.muted },
          ]}
        />
      </View>
    );
  }

  if (summary.method === "custom" && summary.custom) {
    const c = summary.custom;
    return (
      <View className="mt-1.5">
        <Text className="font-sans text-xs text-muted-foreground" numberOfLines={1}>
          {c.templateName} · {c.bucketCount} buckets
          {c.bucketsOverTarget > 0 ? (
            <Text style={{ color: colors.danger }}> · {c.bucketsOverTarget} over</Text>
          ) : (
            " · on plan"
          )}
        </Text>
        {c.topBuckets.length > 0 ? (
          <View className="mt-1 flex-row items-center gap-2">
            {c.topBuckets.map((b) => (
              <View key={b.name} className="flex-row items-center gap-1">
                <View
                  className="rounded-full"
                  style={{ width: 8, height: 8, backgroundColor: customRampColors[b.colorRamp] }}
                />
                <Text className="font-sans text-[10px] text-muted-foreground" numberOfLines={1}>
                  {b.name}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
      </View>
    );
  }

  if (summary.method === "envelope" && summary.envelope) {
    const e = summary.envelope;
    const available = e.fundedTotalCents + e.carryInTotalCents;
    const over = e.remainingTotalCents < 0;
    return (
      <View className="mt-1.5">
        <Text className="font-sans text-xs text-muted-foreground" numberOfLines={1}>
          {methodLabel} · {e.envelopeCount} envelopes ·{" "}
          <Text style={{ color: over ? colors.danger : colors.foreground }}>
            {formatCurrency(e.spentThisMonthCents, { compact: true })}
          </Text>{" "}
          of {formatCurrency(Math.max(0, available), { compact: true })}
          {e.envelopesOverBudget > 0 ? (
            <Text style={{ color: colors.danger }}> · {e.envelopesOverBudget} over</Text>
          ) : null}
          {e.carryInTotalCents < 0 ? (
            <Text style={{ color: colors.warning }}>
              {" "}· −{formatCurrency(Math.abs(e.carryInTotalCents), { compact: true })} carried
            </Text>
          ) : null}
        </Text>
        <MiniBar
          segments={[
            { cents: Math.min(e.spentThisMonthCents, Math.max(0, available)), color: over ? colors.danger : colors.success },
            { cents: Math.max(0, available - e.spentThisMonthCents), color: colors.muted },
          ]}
        />
      </View>
    );
  }

  // Method present but its rollup is missing (shape drift / older server) —
  // show the neutral label rather than nothing.
  return (
    <Text className="mt-1.5 font-sans text-xs text-muted-foreground">{methodLabel}</Text>
  );
}
