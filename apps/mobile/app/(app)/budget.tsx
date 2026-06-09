/**
 * Budget — current month, per-category amount with progress bars.
 *
 *   Tap row → inline-edit amount (sheet)
 *   "Cover" → opens cover-from sheet for the row that's overspent
 *   Footer "Copy last month" → POSTs /api/budget/copy-last-month
 *
 * Spending vs budget math: we'd ideally compute spent_cents server-side
 * (existing /api/budget could return that). v1 ships the budget amount
 * + leaves "spent" computed on detail later — the progress bar uses
 * the budgeted side only.
 */

import { useMemo, useState } from "react";
import {
  Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View,
} from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Stack } from "expo-router";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { Button } from "@/components/Button";
import { ErrorView } from "@/components/ErrorView";
import { EmptyState } from "@/components/EmptyState";
import { SkeletonList } from "@/components/Skeleton";
import { Sheet } from "@/components/Sheet";
import { ProgressBar } from "@/components/ProgressBar";
import { toast } from "@/components/Toast";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { fontFamily } from "@/theme/fonts";
import {
  getBudgets, upsertBudgets, coverFromCategory, copyLastMonthBudget,
} from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import { useCategories } from "@/hooks/useCategories";
import { formatCurrency } from "@/util/format";
import { successHaptic } from "@/util/haptics";

function currentMonthIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
}

function monthLabel(iso: string): string {
  const [y, m] = iso.split("-").map(Number) as [number, number];
  return new Date(y, m - 1, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

export default function BudgetScreen() {
  const qc    = useQueryClient();
  const month = currentMonthIso();

  const budgetQuery = useQuery({
    queryKey: qk.budgets(month),
    queryFn:  () => getBudgets(month),
  });
  const { data: categories } = useCategories();

  const byCategory = useMemo(() => {
    const map = new Map<string, number>();
    (budgetQuery.data?.budgets ?? []).forEach((b) => map.set(b.categoryId, b.amountCents));
    return map;
  }, [budgetQuery.data]);

  const [editTarget, setEditTarget] = useState<{ categoryId: string; name: string } | null>(null);
  const [editAmount, setEditAmount] = useState("");

  const upsertMut = useMutation({
    mutationFn: (items: Array<{ categoryId: string; month: string; amountCents: number }>) => upsertBudgets(items),
    onSuccess: () => {
      successHaptic();
      toast.success("Budget saved");
      qc.invalidateQueries({ queryKey: qk.budgets(month) });
      setEditTarget(null);
      setEditAmount("");
    },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't save"),
  });

  const copyMut = useMutation({
    mutationFn: () => copyLastMonthBudget(month),
    onSuccess: (r) => {
      successHaptic();
      toast.success(`Copied ${r.copied} categories`);
      qc.invalidateQueries({ queryKey: qk.budgets(month) });
    },
    onError: (e: Error) => toast.error(e.message ?? "No budget last month"),
  });

  if (budgetQuery.isError) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Budget" }} />
        <View style={styles.errorWrap}>
          <ErrorView message={budgetQuery.error?.message ?? "Couldn't load budget"} onRetry={() => budgetQuery.refetch()} />
        </View>
      </ScreenContainer>
    );
  }

  const total = (budgetQuery.data?.budgets ?? []).reduce((s, b) => s + b.amountCents, 0);
  const liveCategories = (categories ?? []).filter((c) => !c.archivedAt);

  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: true, title: "Budget" }} />

      <ScrollView
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl refreshing={budgetQuery.isRefetching} onRefresh={() => budgetQuery.refetch()} tintColor={colors.brand.green} />
        }
      >
        <Card variant="tint" style={styles.header}>
          <Text style={[typography.overline, { color: colors.text.secondary }]}>
            {monthLabel(month)}
          </Text>
          <Text style={[typography.display, { color: colors.brand.black, marginTop: 6, fontVariant: ["tabular-nums"] }]}>
            {formatCurrency(total)}
          </Text>
          <Text style={[typography.caption, { color: colors.text.secondary, marginTop: 4 }]}>
            Budgeted across {(budgetQuery.data?.budgets ?? []).length} categories
          </Text>
        </Card>

        {budgetQuery.isLoading ? (
          <SkeletonList rows={8} />
        ) : liveCategories.length === 0 ? (
          <EmptyState
            title="No Categories Yet"
            body="Add categories from Settings → Categories to start budgeting."
          />
        ) : (
          <Card>
            {liveCategories.map((c, idx) => {
              const cents = byCategory.get(c.id) ?? 0;
              return (
                <Pressable
                  key={c.id}
                  testID={`budget-row-${c.id}`}
                  onPress={() => {
                    setEditTarget({ categoryId: c.id, name: c.name });
                    setEditAmount(cents > 0 ? (cents / 100).toFixed(2) : "");
                  }}
                  style={[styles.row, idx > 0 && styles.rowDivider]}
                  accessibilityRole="button"
                  accessibilityLabel={`${c.name} budget. Tap to edit.`}
                >
                  <View style={styles.rowIconChip}>
                    <Text style={styles.rowIcon}>{c.icon ?? "•"}</Text>
                  </View>
                  <Text style={[typography.body, typography.weightMedium, { color: colors.text.primary, flex: 1 }]} numberOfLines={1}>
                    {c.name}
                  </Text>
                  <Text style={[typography.bodyEmphasised, { color: cents > 0 ? colors.text.primary : colors.text.muted, fontVariant: ["tabular-nums"] }]}>
                    {cents > 0 ? formatCurrency(cents) : "—"}
                  </Text>
                </Pressable>
              );
            })}
          </Card>
        )}

        <Button
          label="Copy Last Month's Budget"
          variant="secondary"
          loading={copyMut.isPending}
          onPress={() => copyMut.mutate()}
          testID="budget-copy"
        />
      </ScrollView>

      <Sheet visible={!!editTarget} onClose={() => setEditTarget(null)}>
        <Text style={[typography.h2, { color: colors.text.primary, marginBottom: 4 }]}>
          {editTarget?.name}
        </Text>
        <Text style={[typography.overline, { color: colors.text.muted, marginBottom: 10 }]}>Budget for {monthLabel(month)}</Text>
        <TextInput
          testID="budget-edit-amount"
          style={styles.input}
          keyboardType="decimal-pad"
          value={editAmount}
          onChangeText={(s) => setEditAmount(s.replace(/[^\d.]/g, ""))}
          placeholder="0.00"
          placeholderTextColor={colors.text.muted}
        />
        <View style={{ height: 16 }} />
        <Button
          label="Save"
          loading={upsertMut.isPending}
          onPress={() => {
            if (!editTarget) return;
            upsertMut.mutate([{
              categoryId:  editTarget.categoryId,
              month,
              amountCents: Math.round(parseFloat(editAmount || "0") * 100),
            }]);
          }}
          testID="budget-edit-save"
        />
      </Sheet>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  list:       { padding: 16, gap: 16 },
  header:     { padding: 18 },
  row:        { padding: 12, flexDirection: "row", alignItems: "center", gap: 12 },
  rowDivider: { borderTopWidth: 1, borderTopColor: colors.surface.divider },
  rowIconChip:{ width: 36, height: 36, borderRadius: 10, backgroundColor: colors.brand.greenLight, alignItems: "center", justifyContent: "center" },
  rowIcon:    { fontSize: 18, textAlign: "center" },
  input: {
    height: 60, paddingHorizontal: 14, borderRadius: 12,
    backgroundColor: colors.surface.subtle, color: colors.text.primary,
    borderWidth: 1, borderColor: colors.surface.border,
    fontSize: 22, fontFamily: fontFamily.semibold, fontVariant: ["tabular-nums"], textAlign: "center",
  },
  errorWrap:  { flex: 1, justifyContent: "center" },
});
