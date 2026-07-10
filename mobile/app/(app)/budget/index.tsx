import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { useRouter } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import ReanimatedSwipeable from "react-native-gesture-handler/ReanimatedSwipeable";
import {
  calcPercentUsed,
  currentMonthKey,
  formatCurrency,
  monthLabel,
  type Category,
} from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { trackEvent } from "@/lib/analytics";
import { messageForError } from "@/lib/errors/messages";
import { useBudgetMonthMutations } from "@/hooks/useBudgetMonthMutations";
import { Screen } from "@/components/layout/Screen";
import { TabHeader } from "@/components/layout/TabHeader";
import {
  ActionSheet,
  BottomSheet,
  BudgetProgressBar,
  Button,
  Card,
  CategoryCard,
  CurrencyInput,
  EmptyState,
  ErrorState,
  InlineAlert,
  Input,
  useToast,
  type BudgetCategoryView,
} from "@/components/ui";
import { BudgetSkeleton } from "@/components/skeletons";
import {
  CustomSection,
  EnvelopeSection,
  FiftyThirtyTwentySection,
  PayYourselfFirstSection,
  PlanAheadBucketBand,
  ZeroBasedSection,
} from "@/components/method-dashboard";
import { useBudgetMethod } from "@/hooks/useBudgetMethod";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

const LOOKBACK_MONTHS = 12;

const ICON_CHOICES = [
  "🏠", "🍽️", "🛒", "🚗", "⛽", "🎬", "🎮", "👕", "💊", "🏋️",
  "✈️", "🎁", "📱", "💡", "🐾", "👶", "📚", "☕", "💄", "💰",
];

/** Months between two YYYY-MM keys (a − b). */
function monthDiff(a: string, b: string): number {
  const [ay, am] = a.split("-").map(Number) as [number, number];
  const [by, bm] = b.split("-").map(Number) as [number, number];
  return (ay - by) * 12 + (am - bm);
}

function shiftMonth(key: string, delta: number): string {
  const [y, m] = key.split("-").map(Number) as [number, number];
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function daysLeftInMonth(key: string): number {
  const now = new Date();
  if (key !== currentMonthKey(now)) return 0;
  const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  return Math.max(1, lastDay - now.getDate() + 1);
}

export default function BudgetScreen() {
  const router = useRouter();
  const toast = useToast();
  const bm = useBudgetMethod();
  const [pyfRefreshing, setPyfRefreshing] = useState(false);
  const currentMonth = currentMonthKey();
  const [month, setMonth] = useState(currentMonth);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const [dismissedInsights, setDismissedInsights] = useState<Set<string>>(new Set());
  const [addOpen, setAddOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newIcon, setNewIcon] = useState<string>(ICON_CHOICES[0] ?? "💰");
  const [newTargetCents, setNewTargetCents] = useState<number | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editCents, setEditCents] = useState<number | null>(null);

  const { monthParam, budgetKey, saveTarget, archiveCategory } = useBudgetMonthMutations(month);

  useEffect(() => {
    trackEvent("budget_viewed");
  }, []);

  const budget = useQuery({
    queryKey: budgetKey,
    queryFn: () => api.budget.get(monthParam),
    staleTime: 10 * 60 * 1000,
  });
  const categoriesQuery = useQuery({
    queryKey: queryKeys.categories,
    queryFn: api.categories.list,
    staleTime: 10 * 60 * 1000,
  });

  const createCategory = useMutation({
    mutationFn: async () => {
      const { id } = await api.categories.create({ name: newName.trim(), icon: newIcon });
      if (newTargetCents !== null && newTargetCents > 0) {
        await api.budget.put({
          items: [{ categoryId: id, month: monthParam, amountCents: newTargetCents }],
        });
      }
    },
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setAddOpen(false);
      setNewName("");
      setNewTargetCents(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.categories });
      void queryClient.invalidateQueries({ queryKey: queryKeys.budget.all });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const catById = useMemo(
    () => new Map<string, Category>((categoriesQuery.data?.categories ?? []).map((c) => [c.id, c])),
    [categoriesQuery.data],
  );

  const rows: BudgetCategoryView[] = useMemo(() => {
    const list = (budget.data?.budgets ?? []).flatMap((b) => {
      const cat = catById.get(b.categoryId);
      if (!cat || cat.isIncome || cat.archivedAt) return [];
      return [{
        categoryId: b.categoryId,
        name: cat.name,
        icon: cat.icon,
        color: cat.color,
        spentCents: b.spentCents,
        budgetedCents: b.amountCents + b.rolloverCents,
        rolloverCents: b.rolloverCents,
        budgetId: b.id,
        rolloverEnabled: b.rollover,
        previousMonthSpentCents: b.previousMonthSpentCents,
      }];
    });
    // Over-budget first, then by % spent descending.
    return list.sort((a, b) => {
      const pa = calcPercentUsed(a.spentCents, a.budgetedCents);
      const pb = calcPercentUsed(b.spentCents, b.budgetedCents);
      const overA = pa >= 100 ? 1 : 0;
      const overB = pb >= 100 ? 1 : 0;
      if (overA !== overB) return overB - overA;
      return pb - pa;
    });
  }, [budget.data, catById]);

  const totalSpent = rows.reduce((s, r) => s + r.spentCents, 0);
  const totalBudgeted = rows.reduce((s, r) => s + r.budgetedCents, 0);
  const totalRollover = rows.reduce((s, r) => s + (r.rolloverCents ?? 0), 0);
  const remaining = totalBudgeted - totalSpent;
  const daysLeft = daysLeftInMonth(month);
  const insights = rows.filter((r) => {
    const pct = calcPercentUsed(r.spentCents, r.budgetedCents);
    return pct > 90 && pct < 100 && daysLeft > 7 && !dismissedInsights.has(r.categoryId);
  });

  const atOldestMonth = monthDiff(currentMonth, month) >= LOOKBACK_MONTHS;
  const atCurrentMonth = month === currentMonth;

  // Web parity (2026-06-12): for a completed mapping-table method the method
  // section IS the budget — when there are no classic budget rows, demote the
  // classic category tools behind an expander instead of showing an empty
  // grid that reads as unfinished setup. Plan-ahead keeps the grid (it IS
  // that method's day-to-day surface).
  const isMappingTableMethod =
    bm.method === "zero_based" ||
    bm.method === "fifty_thirty_twenty" ||
    bm.method === "custom" ||
    bm.method === "envelope";
  const collapseClassic =
    atCurrentMonth && bm.isSetupComplete && isMappingTableMethod && rows.length === 0 && !budget.isLoading;
  const [classicToolsOpen, setClassicToolsOpen] = useState(false);

  const onSaveTarget = useCallback(
    (categoryId: string, cents: number) => saveTarget.mutate({ categoryId, cents }),
    [saveTarget],
  );

  const isLoading = budget.isLoading || categoriesQuery.isLoading;
  const isError = budget.isError || categoriesQuery.isError;

  // Edit-targets entry (web parity, 2026-06-12): targets are edited FROM the
  // budget surface — the Settings row is gone. The budget-targets index
  // handles partner/custom/PYF notices and routing itself.
  const editTargetsRow =
    bm.isSetupComplete && bm.method ? (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Edit budget targets"
        onPress={() => router.push("/(app)/settings/budget-targets")}
        className="mb-3 flex-row items-center justify-between rounded-2xl border border-border bg-surface px-4 py-3 active:opacity-80"
        style={{ minHeight: MIN_TOUCH_TARGET }}
      >
        <View className="flex-1 pr-3">
          <Text className="font-sans text-sm font-semibold text-foreground">
            Edit budget targets
          </Text>
          <Text className="mt-0.5 font-sans text-xs text-muted-foreground">
            Income and your method&apos;s targets
          </Text>
        </View>
        <Text className="font-sans text-lg text-muted-foreground">›</Text>
      </Pressable>
    ) : null;

  // Method framing (web parity — /app/budget): the method's own view renders
  // above the classic envelope tools. Current month only — the summary
  // endpoints are current-month. The sections carry their own px-4.
  const methodSection = (
    <>
      {atCurrentMonth &&
      bm.isSetupComplete &&
      (bm.method === "zero_based" ||
        bm.method === "fifty_thirty_twenty" ||
        bm.method === "custom" ||
        bm.method === "envelope") ? (
        <View style={{ marginHorizontal: -16, marginBottom: 12 }}>
          {bm.method === "zero_based" ? <ZeroBasedSection /> : null}
          {bm.method === "fifty_thirty_twenty" ? <FiftyThirtyTwentySection /> : null}
          {bm.method === "custom" ? <CustomSection /> : null}
          {bm.method === "envelope" ? <EnvelopeSection /> : null}
        </View>
      ) : null}
      {atCurrentMonth && bm.isSetupComplete && bm.method === "plan_ahead" && bm.planAhead ? (
        <PlanAheadBucketBand
          fixedTotalCents={bm.planAhead.fixedTotalCents}
          daytodayBudgetCents={bm.planAhead.daytodayBudgetCents}
          sinkingTotalCents={bm.planAhead.sinkingTotalCents}
          monthlyIncomeCents={bm.monthlyIncomeCents}
        />
      ) : null}
    </>
  );

  // Pay Yourself First replaces the envelope UI entirely (web parity —
  // /app/budget): the method has no transaction categories, and a
  // category-envelope grid contradicts its character. The section component
  // is the same one the dashboard renders (self-fetching).
  if (bm.method === "pay_yourself_first" && bm.isSetupComplete) {
    return (
      <Screen>
        <ScrollView
          contentContainerStyle={{ paddingBottom: 32 }}
          refreshControl={
            <RefreshControl
              refreshing={pyfRefreshing}
              onRefresh={() => {
                setPyfRefreshing(true);
                void queryClient
                  .refetchQueries({ queryKey: queryKeys.budgetMethod.payYourselfFirstSummary })
                  .finally(() => setPyfRefreshing(false));
              }}
              tintColor={colors.primary}
            />
          }
        >
          <View className="px-4 pt-2">
            <Text className="font-sans text-lg font-semibold text-foreground">
              Pay Yourself First
            </Text>
            <Text className="mt-1 font-sans text-xs text-muted-foreground">
              {bm.isSharedBudget && bm.sharedBudgetOwnerName
                ? `You're viewing ${bm.sharedBudgetOwnerName}'s budget. `
                : ""}
              Your method doesn&apos;t use category envelopes — savings come out first, the
              rest is yours to spend.
            </Text>
          </View>
          {/* Owner edits the savings target inline (web parity); partners
              following the household budget stay read-only. */}
          <PayYourselfFirstSection canEdit={!bm.isSharedBudget} />
        </ScrollView>
      </Screen>
    );
  }

  return (
    <Screen>
      {/* Month selector */}
      <TabHeader
        centerSlot={
          <View className="flex-row items-center gap-1">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Previous month"
              disabled={atOldestMonth}
              onPress={() => setMonth((m) => shiftMonth(m, -1))}
              className="items-center justify-center active:opacity-70"
              style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET, opacity: atOldestMonth ? 0.3 : 1 }}
            >
              <Text className="font-sans text-2xl text-primary">‹</Text>
            </Pressable>
            <Text className="font-sans text-lg font-semibold text-foreground">{monthLabel(month)}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Next month"
              disabled={atCurrentMonth}
              onPress={() => setMonth((m) => shiftMonth(m, 1))}
              className="items-center justify-center active:opacity-70"
              style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET, opacity: atCurrentMonth ? 0.3 : 1 }}
            >
              <Text className="font-sans text-2xl text-primary">›</Text>
            </Pressable>
          </View>
        }
      />

      {isLoading ? (
        <BudgetSkeleton />
      ) : isError ? (
        <ErrorState onRetry={() => void budget.refetch()} />
      ) : collapseClassic && !classicToolsOpen ? (
        // The method section IS the budget; classic category tools stay one
        // tap away instead of rendering as an empty grid.
        <ScrollView
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}
          refreshControl={
            <RefreshControl
              refreshing={budget.isRefetching}
              onRefresh={() => void budget.refetch()}
              tintColor={colors.primary}
            />
          }
        >
          {methodSection}
          {editTargetsRow}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Show optional category budgets"
            onPress={() => setClassicToolsOpen(true)}
            className="rounded-2xl border border-border bg-surface px-4 py-3 active:opacity-80"
            style={{ minHeight: MIN_TOUCH_TARGET }}
          >
            <View className="flex-row items-center justify-between">
              <Text className="font-sans text-sm font-semibold text-foreground">
                Category budgets (optional)
              </Text>
              <Text className="font-sans text-lg text-muted-foreground">›</Text>
            </View>
            <Text className="mt-0.5 font-sans text-xs text-muted-foreground">
              Your method already tracks spending above. Open this to also set classic
              per-category monthly limits with rollover — an extra layer, not required.
            </Text>
          </Pressable>
        </ScrollView>
      ) : (
        <FlashList
          data={rows}
          keyExtractor={(r) => r.categoryId}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 96 }}
          refreshControl={
            <RefreshControl
              refreshing={budget.isRefetching}
              onRefresh={() => void budget.refetch()}
              tintColor={colors.primary}
            />
          }
          ListHeaderComponent={
            <View>
              {methodSection}
              {editTargetsRow}
              <Card style={{ marginBottom: 12 }}>
                <View style={{ height: 12, justifyContent: "center" }}>
                  <BudgetProgressBar spentCents={totalSpent} budgetedCents={totalBudgeted} />
                </View>
                <Text className="mt-2 font-sans text-sm text-muted-foreground">
                  {formatCurrency(totalSpent)} spent of {formatCurrency(totalBudgeted)} budgeted
                </Text>
                {totalRollover !== 0 ? (
                  <Text className="mt-0.5 font-sans text-xs text-muted-foreground">
                    {totalRollover > 0
                      ? `↻ includes ${formatCurrency(totalRollover, { compact: true })} carried over from last month`
                      : `↻ ${formatCurrency(Math.abs(totalRollover), { compact: true })} overspend carried from last month`}
                  </Text>
                ) : null}
                <Text
                  className="mt-0.5 font-sans text-sm font-semibold"
                  style={{ color: remaining >= 0 ? colors.primary : colors.danger }}
                >
                  {formatCurrency(Math.abs(remaining))} {remaining >= 0 ? "remaining" : "over"}
                </Text>
              </Card>
              {insights.length > 0 ? (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ gap: 8 }}
                  style={{ marginBottom: 12 }}
                >
                  {insights.map((r) => (
                    <InlineAlert
                      key={r.categoryId}
                      compact
                      variant="warning"
                      message={`You're ${Math.round(calcPercentUsed(r.spentCents, r.budgetedCents))}% through ${r.name} with ${daysLeft} days left`}
                      onDismiss={() => setDismissedInsights((s) => new Set([...s, r.categoryId]))}
                    />
                  ))}
                </ScrollView>
              ) : null}
            </View>
          }
          ListEmptyComponent={
            <EmptyState
              icon="💰"
              title={`No budget for ${monthLabel(month)}`}
              body="Add a category and set a monthly target to start budgeting this month."
              action={{ label: "Add Category", onPress: () => setAddOpen(true) }}
            />
          }
          renderItem={({ item }) =>
            editingId === item.categoryId ? (
              <Card style={{ marginBottom: 10 }}>
                <View className="flex-row items-center gap-2">
                  <Text className="text-xl">{item.icon ?? "📊"}</Text>
                  <Text className="flex-1 font-sans text-base font-semibold text-foreground">
                    {item.name}
                  </Text>
                </View>
                <View className="mt-2">
                  <CurrencyInput
                    autoFocus
                    valueCents={editCents}
                    onChangeCents={setEditCents}
                    onBlur={() => {
                      // Compare against the raw target (envelope minus
                      // rollover) — saving the envelope value back would
                      // compound the rollover into the target.
                      const rawTarget = item.budgetedCents - (item.rolloverCents ?? 0);
                      if (editCents !== null && editCents !== rawTarget) {
                        onSaveTarget(item.categoryId, editCents);
                      }
                      setEditingId(null);
                    }}
                    accessibilityLabel={`${item.name} monthly target`}
                  />
                </View>
              </Card>
            ) : (
              <ReanimatedSwipeable
                friction={2}
                rightThreshold={40}
                overshootRight={false}
                renderRightActions={() => (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Delete ${item.name}`}
                    onPress={() => setDeleteTarget({ id: item.categoryId, name: item.name })}
                    className="mb-2.5 items-center justify-center rounded-2xl px-5"
                    style={{ backgroundColor: colors.danger }}
                  >
                    <Text className="font-sans text-sm font-semibold text-white">Delete</Text>
                  </Pressable>
                )}
              >
                <CategoryCard
                  variant="full"
                  category={item}
                  onPress={() =>
                    router.push({
                      pathname: "/(app)/budget/category/[id]",
                      params: { id: item.categoryId, month },
                    })
                  }
                  onEditTarget={() => {
                    // Prefill the raw monthly target, not the envelope.
                    setEditCents(item.budgetedCents - (item.rolloverCents ?? 0));
                    setEditingId(item.categoryId);
                  }}
                />
              </ReanimatedSwipeable>
            )
          }
        />
      )}

      {/* Sticky add button — belongs to the classic tools; hidden while
          they're collapsed behind the expander. */}
      {!(collapseClassic && !classicToolsOpen) ? (
        <View className="absolute bottom-3 left-4 right-4">
          <Button onPress={() => setAddOpen(true)}>Add category</Button>
        </View>
      ) : null}

      {/* Add category sheet */}
      <BottomSheet isOpen={addOpen} onClose={() => setAddOpen(false)} snapPoints={[0.6, 0.9]}>
        <ScrollView className="flex-1 px-4" keyboardShouldPersistTaps="handled">
          <Text className="mb-3 font-sans text-lg font-semibold text-foreground">New category</Text>
          <Input
            label="Name"
            value={newName}
            onChangeText={setNewName}
            placeholder="e.g. Groceries"
            maxLength={80}
          />
          <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">Icon</Text>
          <View className="flex-row flex-wrap">
            {ICON_CHOICES.map((emoji) => (
              <Pressable
                key={emoji}
                accessibilityRole="button"
                accessibilityLabel={`Icon ${emoji}`}
                onPress={() => setNewIcon(emoji)}
                className="items-center justify-center rounded-xl"
                style={{
                  width: MIN_TOUCH_TARGET,
                  height: MIN_TOUCH_TARGET,
                  backgroundColor: newIcon === emoji ? colors.muted : "transparent",
                  borderWidth: newIcon === emoji ? 1 : 0,
                  borderColor: colors.primary,
                }}
              >
                <Text className="text-xl">{emoji}</Text>
              </Pressable>
            ))}
          </View>
          <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">
            Monthly target
          </Text>
          <CurrencyInput valueCents={newTargetCents} onChangeCents={setNewTargetCents} />
          <View className="mt-5 pb-6">
            <Button
              onPress={() => createCategory.mutate()}
              loading={createCategory.isPending}
              disabled={newName.trim().length === 0}
            >
              Save category
            </Button>
          </View>
        </ScrollView>
      </BottomSheet>

      {/* Delete (archive) confirmation — swipe-to-delete's only affordance on
          this screen; a second, visible delete action also lives in the
          category detail screen for anyone who never discovers the swipe. */}
      <ActionSheet
        isOpen={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        title={deleteTarget ? `Delete "${deleteTarget.name}"? Its transactions keep their history.` : undefined}
        actions={[
          {
            label: "Delete Category",
            variant: "danger",
            onPress: () => {
              if (deleteTarget) archiveCategory.mutate(deleteTarget.id);
              setDeleteTarget(null);
            },
          },
        ]}
      />
    </Screen>
  );
}
