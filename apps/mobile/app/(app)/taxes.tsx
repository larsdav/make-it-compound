/**
 * Taxes — surfaces the year-end deduction summary from /api/tax-summary.
 * Read-only on mobile v1; setting tax-line tags happens on web.
 *
 * Shows total deductible spend, broken down by tax_line bucket. Each
 * row has an estimated savings figure based on the user's marginal
 * bracket (defaults to 22% federal if /api/tax-inputs hasn't been set).
 */

import { useMemo } from "react";
import {
  RefreshControl, ScrollView, StyleSheet, Text, View,
} from "react-native";
import { Stack } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { EmptyState } from "@/components/EmptyState";
import { ErrorView } from "@/components/ErrorView";
import { SkeletonList } from "@/components/Skeleton";
import { ListRow } from "@/components/ListRow";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { api } from "@/api/client";
import { formatCurrency } from "@/util/format";

interface TaxLineRow {
  taxLine:        string;
  label:          string;
  totalCents:     number;
  estSavingsCents: number;
  txCount:        number;
}
interface TaxSummary {
  year:           number;
  totalDeductibleCents: number;
  totalSavingsCents:    number;
  marginalRateBp:       number; // basis points, e.g. 2200 = 22%
  lines:                TaxLineRow[];
}

const TAX_LINE_LABELS: Record<string, string> = {
  mortgage_interest: "Mortgage interest",
  charitable:        "Charitable giving",
  medical:           "Medical & dental",
  state_taxes:       "State + local taxes",
  business_expense:  "Business expenses",
  education:         "Education",
  child_care:        "Child care",
  other:             "Other",
};

export default function TaxesScreen() {
  const year = new Date().getFullYear();

  const query = useQuery({
    queryKey: ["tax-summary", year],
    queryFn:  () => api<TaxSummary>(`/api/tax-summary?year=${year}`),
  });

  const sorted = useMemo(
    () => (query.data?.lines ?? []).slice().sort((a, b) => b.totalCents - a.totalCents),
    [query.data],
  );

  if (query.isError) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Taxes" }} />
        <View style={{ padding: 16 }}>
          <ErrorView message={query.error?.message ?? "Couldn't load tax summary."} onRetry={() => query.refetch()} />
        </View>
      </ScreenContainer>
    );
  }

  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: true, title: `${year} Taxes` }} />

      {query.isLoading ? (
        <View style={{ padding: 16 }}>
          <View style={{ height: 96 }} />
          <SkeletonList rows={6} />
        </View>
      ) : !query.data || sorted.length === 0 ? (
        <EmptyState
          icon="receipt-outline"
          title="No deductible activity yet"
          body="Tag categories with a tax line in Settings → Categories on the web to start tracking deductions."
        />
      ) : (
        <ScrollView
          contentContainerStyle={styles.content}
          refreshControl={
            <RefreshControl refreshing={query.isRefetching} onRefresh={() => query.refetch()} tintColor={colors.brand.green} />
          }
        >
          <Card variant="tint" style={styles.summary}>
            <Text style={[typography.overline, { color: colors.text.secondary }]}>
              Total deductible
            </Text>
            <Text style={[typography.display, { color: colors.brand.black, marginTop: 6, fontVariant: ["tabular-nums"] }]}>
              {formatCurrency(query.data.totalDeductibleCents)}
            </Text>
            <Text style={[typography.body, { color: colors.text.secondary, marginTop: 8 }]}>
              Estimated tax savings:{" "}
              <Text style={[typography.bodyEmphasised, { color: colors.state.success }]}>
                {formatCurrency(query.data.totalSavingsCents)}
              </Text>
            </Text>
            <Text style={[typography.caption, { color: colors.text.muted, marginTop: 4 }]}>
              Based on {(query.data.marginalRateBp / 100).toFixed(0)}% marginal rate.
              Configure under Settings → Tax inputs on the web.
            </Text>
          </Card>

          <Text style={styles.sectionLabel}>By category</Text>
          <Card>
            {sorted.map((line, idx) => (
              <ListRow
                key={line.taxLine}
                title={TAX_LINE_LABELS[line.taxLine] ?? line.label ?? line.taxLine}
                subtitle={`${line.txCount} ${line.txCount === 1 ? "transaction" : "transactions"} · saves ~${formatCurrency(line.estSavingsCents)}`}
                divider={idx > 0}
                right={
                  <Text style={[typography.bodyEmphasised, { color: colors.text.primary, fontVariant: ["tabular-nums"] }]}>
                    {formatCurrency(line.totalCents)}
                  </Text>
                }
                testID={`tax-line-${line.taxLine}`}
              />
            ))}
          </Card>

          <Text style={[typography.caption, styles.disclaimer]}>
            Estimates only — not tax advice. Use these numbers as a starting point and confirm
            deductibility with a tax professional or your tax-prep software.
          </Text>
        </ScrollView>
      )}
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  content:      { padding: 16, gap: 16 },
  summary:      { padding: 18 },
  sectionLabel: { ...typography.overline, color: colors.text.muted, paddingHorizontal: 4, marginBottom: 8 },
  disclaimer:   { ...typography.caption, color: colors.text.muted, marginTop: 8 },
});
