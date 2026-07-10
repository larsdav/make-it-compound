import { useMemo, useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import {
  amortize,
  formatCurrency,
  type InterestAccountResponse,
  type InterestKindWire,
  type InterestSummaryResponse,
} from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { BottomSheet, Button, Card, CurrencyInput, EmptyState, ErrorState, Input, useToast } from "@/components/ui";
import { ChartReportSkeleton } from "@/components/skeletons";
import { colors, interestKindColors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

/** Same labels + deductibility notes as the web page's KIND_META. */
const KIND_LABELS: Record<InterestKindWire, string> = {
  mortgage:    "Mortgage",
  student:     "Student loans",
  credit_card: "Credit cards",
  auto:        "Auto loans",
  other:       "Other interest",
};

/** Web parity: debts.type vocabulary for the inline "Set APR" form. */
function kindToDebtType(k: InterestKindWire): string {
  switch (k) {
    case "mortgage":    return "mortgage";
    case "student":     return "student_loan";
    case "credit_card": return "credit_card";
    case "auto":        return "auto";
    default:            return "other";
  }
}

function aprLabel(a: InterestAccountResponse): string | null {
  if (a.aprBps) return `${(a.aprBps / 100).toFixed(2)}% APR`;
  if (a.effectiveAprBps) return `~${(a.effectiveAprBps / 100).toFixed(1)}% APR (est.)`;
  return null;
}

const EXTRA_CHIPS = [0, 50, 100, 200, 500]; // dollars/mo — payoff what-if

/** The five below-the-fold sections that default collapsed (Task: keep the
 *  headline stats + biggest-source card always visible). */
type CollapsibleSection = "byAccount" | "payoffOrder" | "deductibility" | "monthly" | "recentCharges";

/** Same tap-to-expand idiom as settings/categories.tsx's Archived disclosure. */
function SectionHeader({
  label,
  expanded,
  onPress,
}: {
  label: string;
  expanded: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      onPress={onPress}
      className="mb-2 mt-5 flex-row items-center justify-between active:opacity-70"
      style={{ minHeight: MIN_TOUCH_TARGET }}
    >
      <Text className="font-sans text-xs font-semibold uppercase text-muted-foreground">{label}</Text>
      <Text className="font-sans text-sm text-muted-foreground">{expanded ? "▴" : "▾"}</Text>
    </Pressable>
  );
}

export default function InterestScreen() {
  const toast = useToast();
  const summary = useQuery({
    queryKey: queryKeys.interest,
    queryFn: api.interest.summary,
    staleTime: 60 * 60 * 1000,
  });

  // Set-APR sheet (mirror of the web ManualAprForm — upserts a debts row).
  const [aprTarget, setAprTarget] = useState<InterestAccountResponse | null>(null);
  const [aprValue, setAprValue] = useState("");
  const saveApr = useMutation({
    mutationFn: async (t: InterestAccountResponse) => {
      const n = Number(aprValue.replace(/[%,\s]/g, ""));
      if (!Number.isFinite(n) || n < 0 || n > 100) throw new Error("APR must be between 0 and 100");
      const aprBps = Math.round(n * 100);
      if (t.debtId) {
        await api.debts.update(t.debtId, { aprBasisPoints: aprBps });
      } else {
        await api.debts.create({
          name:                 t.name,
          type:                 kindToDebtType(t.kind),
          balanceCents:         Math.abs(t.balanceCents),
          originalBalanceCents: Math.abs(t.balanceCents),
          aprBasisPoints:       aprBps,
          minPaymentCents:      0,
          payoffStrategy:       "avalanche",
          accountId:            t.accountId,
        });
      }
    },
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setAprTarget(null);
      setAprValue("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.interest });
      void queryClient.invalidateQueries({ queryKey: queryKeys.debts.all });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  // 1098 entry sheet (mirror of the web Inline1098Form — PUT /api/tax-inputs;
  // the server accepts dollar strings on the *Cents fields).
  const [sheet1098Open, setSheet1098Open] = useState(false);
  const [mort1098Cents, setMort1098Cents] = useState<number | null>(null);
  const [stud1098Cents, setStud1098Cents] = useState<number | null>(null);
  const save1098 = useMutation({
    mutationFn: () =>
      api.taxInputs.put({
        taxYear: summary.data?.year ?? new Date().getFullYear(),
        // The endpoint takes DOLLARS on the *Cents fields (preprocessor).
        mortgageInterest1098Cents:     mort1098Cents != null ? mort1098Cents / 100 : null,
        studentLoanInterest1098ECents: stud1098Cents != null ? stud1098Cents / 100 : null,
      }),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setSheet1098Open(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.interest });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  // Payoff what-if for the biggest source (web PayoffSlider parity — chips
  // instead of a range input; same shared amortization math).
  const [extraDollars, setExtraDollars] = useState(0);

  // Below-the-fold sections default collapsed — presentation only.
  const [expanded, setExpanded] = useState<Record<CollapsibleSection, boolean>>({
    byAccount: false,
    payoffOrder: false,
    deductibility: false,
    monthly: false,
    recentCharges: false,
  });
  const toggleSection = (key: CollapsibleSection) =>
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));

  const d = summary.data;
  const derived = useMemo(() => {
    if (!d) return null;
    const byDollars = [...d.accounts].sort((a, b) => b.cents - a.cents);
    const byApr = d.accounts
      .filter((p) => (p.aprBps ?? p.effectiveAprBps ?? 0) > 0 && p.balanceCents > 0)
      .sort((a, b) => (b.aprBps ?? b.effectiveAprBps ?? 0) - (a.aprBps ?? a.effectiveAprBps ?? 0));
    const top = byDollars[0] ?? null;
    const baseline = top
      ? Math.max(Math.round(top.balanceCents * 0.02), Math.round(top.annualizedCents / 12) + 5000)
      : 0;
    // MoM delta — current vs prior month from the trailing series.
    const months = d.monthly;
    const thisM = months[months.length - 1];
    const lastM = months[months.length - 2];
    const momDelta = (thisM?.totalCents ?? 0) - (lastM?.totalCents ?? 0);
    const oppCostCents = Math.round(d.projectedYearCents * Math.pow(1.07, 10));
    const annualIncomeCents = d.householdMonthlyIncomeCents * 12;
    return {
      byDollars,
      byApr,
      top,
      baseline,
      momDelta,
      lastMonthCents: lastM?.totalCents ?? 0,
      oppCostCents,
      incomePct: annualIncomeCents > 0 ? (d.projectedYearCents / annualIncomeCents) * 100 : 0,
      maxMonth: Math.max(1, ...months.map((m) => m.totalCents)),
    };
  }, [d]);

  const payoff = useMemo(() => {
    if (!derived?.top) return null;
    const t = derived.top;
    const bps = t.aprBps ?? t.effectiveAprBps ?? 0;
    if (bps <= 0 || t.balanceCents <= 0) return null;
    const base = amortize(t.balanceCents, bps, derived.baseline);
    const withExtra = amortize(t.balanceCents, bps, derived.baseline + extraDollars * 100);
    return { base, withExtra };
  }, [derived, extraDollars]);

  if (summary.isLoading) {
    return (
      <Screen>
        <Header title="Interest" />
        <ChartReportSkeleton label="Loading interest summary" chartHeight={160} rows={5} />
      </Screen>
    );
  }
  if (summary.isError || !d || !derived) {
    return (
      <Screen>
        <Header title="Interest" />
        <ErrorState onRetry={() => void summary.refetch()} />
      </Screen>
    );
  }

  const hasData = d.ytdCents > 0 || d.monthly.length > 0;
  const kindOrder: InterestKindWire[] = ["credit_card", "mortgage", "student", "auto", "other"];

  return (
    <Screen>
      <Header title="Interest" />
      {/* NOTE: no interactive year stepper — /api/interest has no year param
          (server always computes the current calendar year), so this is a
          plain-text subtitle rather than the ‹ year › control on taxes.tsx. */}
      <Text className="px-4 pb-1 font-sans text-sm text-muted-foreground">{d.year}</Text>
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}
        refreshControl={
          <RefreshControl
            refreshing={summary.isRefetching}
            onRefresh={() => void summary.refetch()}
            tintColor={colors.primary}
          />
        }
      >
        {!hasData ? (
          <EmptyState
            icon="🧮"
            title="No Interest Charges Detected Yet"
            body={`We watch for "INTEREST CHARGE" and "FINANCE CHG" line items on your credit and loan accounts. Either you don't carry interest-bearing balances (nice work) or none have posted this year yet.`}
          />
        ) : (
          <>
            {/* Headline stats */}
            <View className="flex-row gap-3">
              <Card style={{ flex: 1 }}>
                <Text className="font-sans text-xs text-muted-foreground">{d.year} so far</Text>
                <Text className="font-sans text-xl font-bold" style={{ color: colors.danger }}>
                  {formatCurrency(d.ytdCents, { compact: true })}
                </Text>
                {derived.lastMonthCents > 0 ? (
                  <Text
                    className="font-sans text-[10px]"
                    style={{ color: derived.momDelta > 0 ? colors.danger : colors.success }}
                  >
                    {derived.momDelta > 0 ? "↑" : "↓"} {formatCurrency(Math.abs(derived.momDelta), { compact: true })} vs last month
                  </Text>
                ) : null}
              </Card>
              <Card style={{ flex: 1 }}>
                <Text className="font-sans text-xs text-muted-foreground">Projected year</Text>
                <Text className="font-sans text-xl font-bold text-foreground">
                  {formatCurrency(d.projectedYearCents, { compact: true })}
                </Text>
                <Text className="font-sans text-[10px] text-muted-foreground">at current pace</Text>
              </Card>
            </View>
            <Card style={{ marginTop: 12 }}>
              <View className="flex-row flex-wrap items-baseline gap-x-6 gap-y-1">
                <View>
                  <Text className="font-sans text-xs text-muted-foreground">Lifetime</Text>
                  <Text className="font-sans text-base font-bold text-foreground">
                    {formatCurrency(d.lifetimeCents, { compact: true })}
                  </Text>
                </View>
                <View>
                  <Text className="font-sans text-xs text-muted-foreground">If invested 10yr @ 7%</Text>
                  <Text className="font-sans text-base font-bold" style={{ color: colors.primary }}>
                    {formatCurrency(derived.oppCostCents, { compact: true })}
                  </Text>
                </View>
                {derived.incomePct > 0 ? (
                  <View>
                    <Text className="font-sans text-xs text-muted-foreground">% of take-home</Text>
                    <Text className="font-sans text-base font-bold" style={{ color: colors.danger }}>
                      {derived.incomePct.toFixed(1)}%
                    </Text>
                  </View>
                ) : null}
              </View>
            </Card>

            {/* Biggest source + payoff what-if */}
            {derived.top && derived.byDollars.length > 1 ? (
              <Card style={{ marginTop: 12, backgroundColor: colors.warningSurface }}>
                <Text className="font-sans text-xs font-semibold" style={{ color: colors.warning }}>
                  BIGGEST INTEREST SOURCE
                </Text>
                <Text className="mt-1 font-sans text-sm text-foreground">
                  <Text className="font-semibold">{derived.top.name}</Text>
                  {derived.top.institution ? ` · ${derived.top.institution}` : ""} is generating{" "}
                  <Text className="font-bold">{formatCurrency(derived.top.cents)}</Text> of your {d.year} interest
                  {aprLabel(derived.top) ? ` at ${aprLabel(derived.top)}` : ""}.
                </Text>
                {payoff ? (
                  <View className="mt-3">
                    <Text className="mb-1 font-sans text-xs font-medium text-foreground">
                      Extra payment per month
                    </Text>
                    <View className="flex-row flex-wrap gap-2">
                      {EXTRA_CHIPS.map((amt) => {
                        const selected = extraDollars === amt;
                        return (
                          <Pressable
                            key={amt}
                            accessibilityRole="button"
                            accessibilityState={{ selected }}
                            onPress={() => setExtraDollars(amt)}
                            className="items-center justify-center rounded-xl px-3"
                            style={{
                              minHeight: MIN_TOUCH_TARGET,
                              backgroundColor: selected ? colors.primary : colors.surface,
                            }}
                          >
                            <Text
                              className="font-sans text-sm font-semibold"
                              style={{ color: selected ? colors.onPrimary : colors.foreground }}
                            >
                              ${amt}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                    {extraDollars > 0 ? (
                      payoff.withExtra ? (
                        <Text className="mt-2 font-sans text-sm text-foreground">
                          Paid off in <Text className="font-bold">{payoff.withExtra.months} mo</Text>
                          {payoff.base && payoff.base.months > payoff.withExtra.months
                            ? ` (${payoff.base.months - payoff.withExtra.months} mo sooner)`
                            : ""}
                          {payoff.base && payoff.base.interestCents > payoff.withExtra.interestCents
                            ? ` — saves ${formatCurrency(payoff.base.interestCents - payoff.withExtra.interestCents)} in interest`
                            : ""}
                          .
                        </Text>
                      ) : (
                        <Text className="mt-2 font-sans text-xs text-muted-foreground">
                          Payment doesn&apos;t cover interest — set an APR for a precise plan.
                        </Text>
                      )
                    ) : (
                      <Text className="mt-2 font-sans text-xs text-muted-foreground">
                        Baseline {formatCurrency(derived.baseline)}/mo. Tap an amount to see the impact.
                      </Text>
                    )}
                  </View>
                ) : null}
              </Card>
            ) : null}

            {/* By account */}
            {derived.byDollars.length > 0 ? (
              <>
                <SectionHeader
                  label={`By account (${d.year})`}
                  expanded={expanded.byAccount}
                  onPress={() => toggleSection("byAccount")}
                />
                {expanded.byAccount ? (
                <Card style={{ paddingVertical: 4 }}>
                  {derived.byDollars.map((p, i) => {
                    const pctOfTotal = d.ytdCents > 0 ? (p.cents / d.ytdCents) * 100 : 0;
                    return (
                      <View
                        key={p.accountId ?? p.name}
                        className={`py-3 ${i > 0 ? "border-t border-border" : ""}`}
                      >
                        <View className="flex-row items-center justify-between gap-2">
                          <View className="flex-1 pr-2">
                            <Text className="font-sans text-sm font-medium text-foreground" numberOfLines={1}>
                              {p.name}
                              {p.institution ? ` · ${p.institution}` : ""}
                            </Text>
                            <View className="flex-row items-center gap-2">
                              <Text className="font-sans text-xs" style={{ color: interestKindColors[p.kind] }}>
                                {KIND_LABELS[p.kind]}
                                {aprLabel(p) ? ` · ${aprLabel(p)}` : ""}
                              </Text>
                              {!p.aprBps && !p.effectiveAprBps && p.accountId ? (
                                <Pressable
                                  accessibilityRole="button"
                                  accessibilityLabel={`Set APR for ${p.name}`}
                                  onPress={() => {
                                    setAprValue("");
                                    setAprTarget(p);
                                  }}
                                  style={{ minHeight: MIN_TOUCH_TARGET, justifyContent: "center" }}
                                >
                                  <Text className="font-sans text-xs font-semibold text-primary">Set APR</Text>
                                </Pressable>
                              ) : null}
                            </View>
                          </View>
                          <View className="items-end">
                            <Text className="font-sans text-sm font-semibold" style={{ color: colors.danger }}>
                              {formatCurrency(p.cents)}
                            </Text>
                            <Text className="font-sans text-[10px] text-muted-foreground">
                              {pctOfTotal.toFixed(0)}% of total
                            </Text>
                          </View>
                        </View>
                        <View className="mt-1.5 h-2 overflow-hidden rounded-full" style={{ backgroundColor: colors.muted }}>
                          <View
                            className="h-full rounded-full"
                            style={{ width: `${Math.min(100, pctOfTotal)}%`, backgroundColor: interestKindColors[p.kind] }}
                          />
                        </View>
                      </View>
                    );
                  })}
                </Card>
                ) : null}
              </>
            ) : null}

            {/* Payoff order (avalanche) */}
            {derived.byApr.length > 0 ? (
              <>
                <SectionHeader
                  label="Pay off in this order (highest APR first)"
                  expanded={expanded.payoffOrder}
                  onPress={() => toggleSection("payoffOrder")}
                />
                {expanded.payoffOrder ? (
                <Card style={{ paddingVertical: 4 }}>
                  {(() => {
                    const topBps = derived.byApr[0]
                      ? (derived.byApr[0].aprBps ?? derived.byApr[0].effectiveAprBps ?? 0)
                      : 0;
                    return derived.byApr.slice(0, 5).map((p, idx) => {
                      const bps = p.aprBps ?? p.effectiveAprBps ?? 0;
                      const annualSavedPer100 = Math.round(100 * 100 * (bps / 10000));
                      const pctOfTop = topBps > 0 ? (bps / topBps) * 100 : 0;
                      return (
                        <View
                          key={`apr-${p.accountId}`}
                          className={`py-3 ${idx > 0 ? "border-t border-border" : ""}`}
                        >
                          <View className="flex-row items-center gap-3">
                            <Text className="w-6 font-sans text-lg font-bold text-muted-foreground">{idx + 1}</Text>
                            <View className="flex-1">
                              <Text className="font-sans text-sm font-medium text-foreground" numberOfLines={1}>
                                {p.name}
                              </Text>
                              <Text className="font-sans text-xs text-muted-foreground">
                                {(bps / 100).toFixed(2)}% APR{p.aprBps ? "" : " (est.)"} · every extra $100/mo saves ~
                                {formatCurrency(annualSavedPer100)}/yr
                              </Text>
                            </View>
                            <Text className="font-sans text-xs font-semibold" style={{ color: colors.danger }}>
                              {formatCurrency(p.cents)}
                            </Text>
                          </View>
                          <View className="mt-1.5 h-2 overflow-hidden rounded-full" style={{ backgroundColor: colors.muted }}>
                            <View
                              className="h-full rounded-full"
                              style={{ width: `${Math.min(100, pctOfTop)}%`, backgroundColor: colors.danger }}
                            />
                          </View>
                        </View>
                      );
                    });
                  })()}
                </Card>
                ) : null}
              </>
            ) : null}

            {/* Deductibility + 1098 entry */}
            {(d.byKind.mortgage > 0 || d.byKind.student > 0) ? (
              <>
              <SectionHeader
                label="Some of this is tax-deductible"
                expanded={expanded.deductibility}
                onPress={() => toggleSection("deductibility")}
              />
              {expanded.deductibility ? (
              <Card>
                <Text className="font-sans text-sm font-semibold text-foreground">
                  Some of this is tax-deductible
                </Text>
                {d.byKind.mortgage > 0 ? (
                  <Text className="mt-1.5 font-sans text-xs text-muted-foreground">
                    <Text className="font-semibold text-foreground">{formatCurrency(d.byKind.mortgage)}</Text> mortgage
                    interest — deductible on Schedule A. Use the exact amount from your lender&apos;s 1098 Box 1.
                  </Text>
                ) : null}
                {d.byKind.student > 0 ? (
                  <Text className="mt-1.5 font-sans text-xs text-muted-foreground">
                    <Text className="font-semibold text-foreground">{formatCurrency(d.byKind.student)}</Text> student
                    loan interest — above-the-line adjustment, capped at $2,500/yr (1098-E).
                  </Text>
                ) : null}
                <View className="mt-2 items-start">
                  <Button
                    variant="ghost"
                    size="sm"
                    onPress={() => {
                      setMort1098Cents(d.taxInputs.mortgageInterest1098Cents);
                      setStud1098Cents(d.taxInputs.studentLoanInterest1098ECents);
                      setSheet1098Open(true);
                    }}
                  >
                    {d.taxInputs.mortgageInterest1098Cents || d.taxInputs.studentLoanInterest1098ECents
                      ? "Edit 1098 amounts"
                      : "Enter 1098 amounts"}
                  </Button>
                </View>
              </Card>
              ) : null}
              </>
            ) : null}

            {/* Last 13 months — stacked bars by kind */}
            <SectionHeader
              label="Last 13 months"
              expanded={expanded.monthly}
              onPress={() => toggleSection("monthly")}
            />
            {expanded.monthly ? (
            <Card>
              <View className="mb-3 flex-row flex-wrap gap-x-3 gap-y-1">
                {kindOrder.map((k) =>
                  d.byKind[k] > 0 ? (
                    <View key={k} className="flex-row items-center gap-1">
                      <View className="h-2 w-2 rounded-sm" style={{ backgroundColor: interestKindColors[k] }} />
                      <Text className="font-sans text-[10px] text-muted-foreground">{KIND_LABELS[k]}</Text>
                    </View>
                  ) : null,
                )}
              </View>
              <View className="h-32 flex-row items-end gap-1">
                {d.monthly.map((m) => (
                  <View key={m.ym} className="flex-1 items-center">
                    <View
                      className="w-full flex-col-reverse overflow-hidden rounded-t-sm"
                      style={{ height: `${Math.max(2, (m.totalCents / derived.maxMonth) * 100)}%` }}
                    >
                      {kindOrder.map((k) => {
                        const h = m.totalCents > 0 ? (m.byKind[k] / m.totalCents) * 100 : 0;
                        if (h === 0) return null;
                        return (
                          <View key={k} style={{ height: `${h}%`, backgroundColor: interestKindColors[k] }} />
                        );
                      })}
                    </View>
                    <Text className="mt-1 font-sans text-[9px] text-muted-foreground">{m.ym.slice(5)}</Text>
                  </View>
                ))}
              </View>
            </Card>
            ) : null}

            {/* Recent charges */}
            {d.recentCharges.length > 0 ? (
              <>
                <SectionHeader
                  label="Recent interest charges"
                  expanded={expanded.recentCharges}
                  onPress={() => toggleSection("recentCharges")}
                />
                {expanded.recentCharges ? (
                <Card style={{ paddingVertical: 4 }}>
                  {d.recentCharges.slice(0, 12).map((t, i) => (
                    <View
                      key={`${t.date}-${i}`}
                      className={`flex-row items-center gap-3 py-3 ${i > 0 ? "border-t border-border" : ""}`}
                    >
                      <View className="flex-1">
                        <Text className="font-sans text-sm font-medium text-foreground" numberOfLines={1}>
                          {t.merchant}
                        </Text>
                        <Text className="font-sans text-xs text-muted-foreground" numberOfLines={1}>
                          {t.institutionName ? `${t.institutionName} · ` : ""}
                          {t.accountName ?? "Account"} · {t.date}
                        </Text>
                      </View>
                      <Text className="font-sans text-sm font-semibold" style={{ color: colors.danger }}>
                        {formatCurrency(t.amountCents)}
                      </Text>
                    </View>
                  ))}
                </Card>
                ) : null}
              </>
            ) : null}
          </>
        )}

        <Text className="mt-5 px-2 text-center font-sans text-xs text-muted-foreground">
          Card payments from checking are treated as transfers, never double-counted — only the
          interest portion shows up here.
        </Text>
      </ScrollView>

      {/* Set APR sheet */}
      <BottomSheet isOpen={aprTarget !== null} onClose={() => setAprTarget(null)} snapPoints={[0.45, 0.8]}>
        {aprTarget ? (
          <View className="px-4">
            <Text className="font-sans text-lg font-semibold text-foreground" numberOfLines={1}>
              Set APR for {aprTarget.name}
            </Text>
            <Text className="mb-3 mt-0.5 font-sans text-xs text-muted-foreground">
              Creates or updates a tracked debt so payoff plans and this page use the real rate.
            </Text>
            <Input
              label="APR (%)"
              value={aprValue}
              onChangeText={setAprValue}
              placeholder="e.g. 24.99"
              keyboardType="decimal-pad"
              maxLength={6}
            />
            <View className="mt-4 pb-6">
              <Button
                loading={saveApr.isPending}
                disabled={aprValue.trim().length === 0}
                onPress={() => {
                  if (!aprTarget) return;
                  const n = Number(aprValue.replace(/[%,\s]/g, ""));
                  if (!Number.isFinite(n) || n < 0 || n > 100) {
                    toast.show({ message: "Enter an APR between 0 and 100.", variant: "error" });
                    return;
                  }
                  saveApr.mutate(aprTarget);
                }}
              >
                Save APR
              </Button>
            </View>
          </View>
        ) : null}
      </BottomSheet>

      {/* 1098 entry sheet */}
      <BottomSheet isOpen={sheet1098Open} onClose={() => setSheet1098Open(false)} snapPoints={[0.55, 0.85]}>
        <View className="px-4">
          <Text className="font-sans text-lg font-semibold text-foreground">Official 1098 amounts</Text>
          <Text className="mb-3 mt-0.5 font-sans text-xs text-muted-foreground">
            Enter the exact figures from your lender&apos;s forms — they override the estimates in your
            tax summary.
          </Text>
          {(d?.byKind.mortgage ?? 0) > 0 ? (
            <View>
              <Text className="mb-1 font-sans text-sm font-medium text-foreground">
                1098 Box 1 (mortgage)
              </Text>
              <CurrencyInput
                valueCents={mort1098Cents}
                onChangeCents={setMort1098Cents}
                accessibilityLabel="1098 Box 1 mortgage interest"
              />
            </View>
          ) : null}
          {(d?.byKind.student ?? 0) > 0 ? (
            <View className="mt-3">
              <Text className="mb-1 font-sans text-sm font-medium text-foreground">
                1098-E (student)
              </Text>
              <CurrencyInput
                valueCents={stud1098Cents}
                onChangeCents={setStud1098Cents}
                accessibilityLabel="1098-E student loan interest"
              />
            </View>
          ) : null}
          <View className="mt-4 pb-6">
            <Button loading={save1098.isPending} onPress={() => save1098.mutate()}>
              Save
            </Button>
          </View>
        </View>
      </BottomSheet>
    </Screen>
  );
}
