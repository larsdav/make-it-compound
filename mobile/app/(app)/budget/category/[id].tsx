import { useMemo, useState } from "react";
import { Pressable, ScrollView, Switch, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import {
  currentMonthKey,
  formatCurrency,
  monthLabel,
  parseApiDate,
  type Category,
  type Transaction,
} from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { useBudgetMonthMutations } from "@/hooks/useBudgetMonthMutations";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import {
  ActionSheet,
  BottomSheet,
  Button,
  CurrencyInput,
  DateField,
  ErrorState,
  Skeleton,
  TransactionRow,
  useToast,
  type BudgetCategoryView,
} from "@/components/ui";
import { CategoryDetailSkeleton, TransactionRowSkeleton } from "@/components/skeletons";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

/** Months between two YYYY-MM keys (a − b). */
function shiftMonth(key: string, delta: number): string {
  const [y, m] = key.split("-").map(Number) as [number, number];
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/**
 * Budget category detail — promoted from the old CategorySheet bottom sheet
 * (a full screen crammed into a sheet). Target editor, rollover toggle, Move
 * Money, 6-month chart, recent transactions, and (new) a visible delete
 * affordance now live on their own screen, reachable by tapping a category
 * row on the budget list. Reuses `useBudgetMonthMutations` — the SAME
 * mutation implementations the budget list screen uses, so cache updates
 * never drift between the two screens.
 */
export default function CategoryDetailScreen() {
  const { id, month: monthQueryParam } = useLocalSearchParams<{ id: string; month?: string }>();
  const router = useRouter();
  const month = monthQueryParam ?? currentMonthKey();

  const { monthParam, budgetKey, saveTarget, setRollover, cover, archiveCategory } =
    useBudgetMonthMutations(month);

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

  const catById = useMemo(
    () => new Map<string, Category>((categoriesQuery.data?.categories ?? []).map((c) => [c.id, c])),
    [categoriesQuery.data],
  );

  const rows: BudgetCategoryView[] = useMemo(() => {
    return (budget.data?.budgets ?? []).flatMap((b) => {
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
  }, [budget.data, catById]);

  const category = rows.find((r) => r.categoryId === id) ?? null;
  const isLoading = budget.isLoading || categoriesQuery.isLoading;
  const isError = budget.isError || categoriesQuery.isError;

  if (isLoading) {
    return (
      <Screen>
        <Header title="Category" />
        <CategoryDetailSkeleton />
      </Screen>
    );
  }
  if (isError) {
    return (
      <Screen>
        <Header title="Category" />
        <ErrorState onRetry={() => void budget.refetch()} />
      </Screen>
    );
  }
  if (!category) {
    return (
      <Screen>
        <Header title="Category" />
        <ErrorState
          title="Category not found"
          body="It may have been deleted, or this month doesn't have a budget for it."
        />
      </Screen>
    );
  }

  return (
    <CategoryDetailContent
      category={category}
      sources={rows.filter((r) => r.categoryId !== category.categoryId)}
      month={month}
      saveTarget={saveTarget}
      setRollover={setRollover}
      cover={cover}
      archiveCategory={archiveCategory}
      onDeleted={() => router.back()}
    />
  );
}

interface CategoryDetailContentProps {
  category: BudgetCategoryView;
  sources: BudgetCategoryView[];
  month: string;
  saveTarget: ReturnType<typeof useBudgetMonthMutations>["saveTarget"];
  setRollover: ReturnType<typeof useBudgetMonthMutations>["setRollover"];
  cover: ReturnType<typeof useBudgetMonthMutations>["cover"];
  archiveCategory: ReturnType<typeof useBudgetMonthMutations>["archiveCategory"];
  onDeleted: () => void;
}

/** Mounted only once `category` has resolved, so its target-editor state can
 *  safely initialize from the real envelope value (mirrors the old
 *  CategorySheet, which only ever mounted once its category prop was ready). */
function CategoryDetailContent({
  category,
  sources,
  month,
  saveTarget,
  setRollover,
  cover,
  archiveCategory,
  onDeleted,
}: CategoryDetailContentProps) {
  const router = useRouter();
  const toast = useToast();

  // The editable target is the RAW monthly amount — budgetedCents is the
  // envelope (target + rollover). Prefilling the envelope would silently
  // inflate the target by the rollover on every save.
  const targetCents = category.budgetedCents - (category.rolloverCents ?? 0);
  const [draftCents, setDraftCents] = useState<number | null>(targetCents);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Move Money (cover) sheet.
  const [coverOpen, setCoverOpen] = useState(false);
  const [coverFromId, setCoverFromId] = useState<string | null>(null);
  const [coverCents, setCoverCents] = useState<number | null>(null);

  // Savings target (sinking fund, migration 0059) — web budget page's
  // Targets panel. "Saved so far" = this envelope's rollover carry,
  // computed server-side by GET /api/budget/targets.
  const targetsQuery = useQuery({
    queryKey: queryKeys.budget.targets,
    queryFn: api.budget.targets.list,
    staleTime: 5 * 60 * 1000,
  });
  const savingsTarget =
    (targetsQuery.data?.targets ?? []).find((t) => t.categoryId === category.categoryId) ?? null;
  const [goalEditorOpen, setGoalEditorOpen] = useState(false);
  const [goalDraftCents, setGoalDraftCents] = useState<number | null>(null);
  const [goalDeadlineOn, setGoalDeadlineOn] = useState(false);
  const [goalDeadline, setGoalDeadline] = useState<Date>(() => {
    const d = new Date();
    d.setMonth(d.getMonth() + 6);
    return d;
  });
  const openGoalEditor = () => {
    setGoalDraftCents(savingsTarget?.targetCents ?? null);
    setGoalDeadlineOn(savingsTarget?.targetDate != null);
    if (savingsTarget?.targetDate) setGoalDeadline(parseApiDate(savingsTarget.targetDate));
    setGoalEditorOpen(true);
  };
  const saveSavingsTarget = useMutation({
    mutationFn: () =>
      api.budget.targets.set({
        categoryId: category.categoryId,
        targetCents: goalDraftCents ?? 0,
        targetDate: goalDeadlineOn
          ? `${goalDeadline.getFullYear()}-${String(goalDeadline.getMonth() + 1).padStart(2, "0")}-${String(goalDeadline.getDate()).padStart(2, "0")}`
          : null,
      }),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setGoalEditorOpen(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.budget.targets });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });
  const removeSavingsTarget = useMutation({
    mutationFn: () => api.budget.targets.remove(category.categoryId),
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      setGoalEditorOpen(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.budget.targets });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const sixMonthsAgo = shiftMonth(month, -5);
  const txns = useQuery({
    queryKey: [...queryKeys.transactions.all, "category-history", category.categoryId, month],
    queryFn: async () => {
      // Page up to 3 pages (300 rows) of the trailing 6 months for this
      // category — enough for the mini chart + the recent list.
      const all: Transaction[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 3; page++) {
        const res = await api.transactions.list({
          category_id: category.categoryId,
          from: `${sixMonthsAgo}-01`,
          limit: 100,
          cursor,
        });
        all.push(...res.transactions);
        if (!res.nextCursor) break;
        cursor = res.nextCursor;
      }
      return all;
    },
    staleTime: 2 * 60 * 1000,
  });

  const history = useMemo(() => {
    const byMonth = new Map<string, number>();
    for (let i = 5; i >= 0; i--) byMonth.set(shiftMonth(month, -i), 0);
    for (const t of txns.data ?? []) {
      if (t.amountCents <= 0) continue; // chart spend only
      const key = t.date.slice(0, 7);
      if (byMonth.has(key)) byMonth.set(key, (byMonth.get(key) ?? 0) + t.amountCents);
    }
    return [...byMonth.entries()];
  }, [txns.data, month]);
  const maxMonthCents = Math.max(1, ...history.map(([, v]) => v));
  const recent = (txns.data ?? []).slice(0, 5);

  const coverFrom = sources.find((r) => r.categoryId === coverFromId) ?? null;

  return (
    <Screen>
      <Header title={category.name} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}>
        <View className="flex-row items-center gap-2 pb-3">
          <Text className="text-2xl">{category.icon ?? "📊"}</Text>
          <Text className="flex-1 font-sans text-lg font-semibold text-foreground" numberOfLines={1}>
            {category.name}
          </Text>
        </View>

        <Text className="mb-1 font-sans text-sm font-medium text-foreground">Monthly target</Text>
        <CurrencyInput
          valueCents={draftCents}
          onChangeCents={setDraftCents}
          onBlur={() => {
            if (draftCents !== null && draftCents !== targetCents) {
              saveTarget.mutate({ categoryId: category.categoryId, cents: draftCents });
            }
          }}
          accessibilityLabel={`${category.name} monthly target`}
        />
        {category.rolloverCents ? (
          <Text className="mt-1 font-sans text-xs text-muted-foreground">
            {category.rolloverCents > 0
              ? `↻ Envelope this month is ${formatCurrency(category.budgetedCents)} — target plus ${formatCurrency(category.rolloverCents)} carried over from last month.`
              : `↻ Envelope this month is ${formatCurrency(category.budgetedCents)} — target minus ${formatCurrency(Math.abs(category.rolloverCents))} of overspend carried from last month.`}
          </Text>
        ) : null}
        {category.budgetId ? (
          <View className="mt-3 flex-row items-center justify-between">
            <View className="flex-1 pr-3">
              <Text className="font-sans text-sm font-medium text-foreground">
                Roll over unspent budget
              </Text>
              <Text className="font-sans text-xs text-muted-foreground">
                Leftovers carry into next month&apos;s envelope.
              </Text>
            </View>
            <Switch
              value={category.rolloverEnabled ?? false}
              onValueChange={(v) => setRollover.mutate({ budgetId: category.budgetId!, rollover: v })}
              trackColor={{ true: colors.primary }}
            />
          </View>
        ) : null}
        <View className="mt-3">
          <Button
            variant="ghost"
            size="sm"
            onPress={() => {
              setCoverFromId(null);
              setCoverCents(null);
              setCoverOpen(true);
            }}
          >
            Move Money into This Envelope
          </Button>
        </View>

        {/* Savings target (sinking fund) — web Targets panel parity. */}
        <Text className="mb-1 mt-5 font-sans text-sm font-medium text-foreground">
          Savings target
        </Text>
        {goalEditorOpen ? (
          <View>
            <CurrencyInput
              valueCents={goalDraftCents}
              onChangeCents={setGoalDraftCents}
              accessibilityLabel={`${category.name} savings target amount`}
            />
            <View className="mt-3 flex-row items-center justify-between">
              <Text className="font-sans text-sm text-foreground">Deadline</Text>
              <Switch
                value={goalDeadlineOn}
                onValueChange={setGoalDeadlineOn}
                trackColor={{ true: colors.primary }}
              />
            </View>
            {goalDeadlineOn ? (
              <View className="mt-2">
                <DateField
                  value={goalDeadline}
                  onChange={setGoalDeadline}
                  minimumDate={new Date()}
                  accessibilityLabel="Savings target deadline"
                />
              </View>
            ) : null}
            <View className="mt-3 flex-row gap-2">
              <View className="flex-1">
                <Button
                  size="sm"
                  loading={saveSavingsTarget.isPending}
                  disabled={!goalDraftCents || goalDraftCents <= 0}
                  onPress={() => saveSavingsTarget.mutate()}
                >
                  Save target
                </Button>
              </View>
              <Button variant="ghost" size="sm" onPress={() => setGoalEditorOpen(false)}>
                Cancel
              </Button>
            </View>
            {savingsTarget ? (
              <Button
                variant="ghost"
                size="sm"
                loading={removeSavingsTarget.isPending}
                onPress={() => removeSavingsTarget.mutate()}
              >
                Remove target
              </Button>
            ) : null}
          </View>
        ) : savingsTarget ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Edit ${category.name} savings target`}
            onPress={openGoalEditor}
            className="active:opacity-70"
          >
            <View className="h-2 overflow-hidden rounded-full" style={{ backgroundColor: colors.muted }}>
              <View
                className="h-2 rounded-full"
                style={{
                  width: `${Math.min(100, savingsTarget.pctComplete)}%`,
                  backgroundColor: colors.primary,
                }}
              />
            </View>
            <Text className="mt-1 font-sans text-sm text-foreground">
              {formatCurrency(savingsTarget.savedCents)} of {formatCurrency(savingsTarget.targetCents)} saved
              {savingsTarget.targetDate
                ? ` · by ${parseApiDate(savingsTarget.targetDate).toLocaleDateString("en-US", { month: "short", year: "numeric" })}`
                : ""}
            </Text>
            <Text className="mt-0.5 font-sans text-xs text-muted-foreground">
              {savingsTarget.status === "reached"
                ? "Target reached 🎉"
                : savingsTarget.status === "overdue"
                  ? `Deadline passed — ${formatCurrency(savingsTarget.remainingCents)} to go`
                  : savingsTarget.suggestedMonthlyCents
                    ? `Set aside ~${formatCurrency(savingsTarget.suggestedMonthlyCents)}/mo to stay on track`
                    : `${formatCurrency(savingsTarget.remainingCents)} to go — rollover builds it up`}
              {" · Tap to edit"}
            </Text>
          </Pressable>
        ) : (
          <View className="items-start">
            <Button variant="ghost" size="sm" onPress={openGoalEditor}>
              Set a Savings Target
            </Button>
            <Text className="font-sans text-xs text-muted-foreground">
              Save toward a big irregular expense — unspent budget rolls over and counts as progress.
            </Text>
          </View>
        )}

        <Text className="mb-2 mt-5 font-sans text-sm font-medium text-foreground">
          Last 6 months
        </Text>
        {txns.isLoading ? (
          <Skeleton width="100%" height={120} borderRadius={12} />
        ) : (
          <View className="h-[120px] flex-row items-end justify-between gap-2">
            {history.map(([key, cents]) => (
              <View key={key} className="flex-1 items-center">
                <View
                  className="w-full rounded-t-md"
                  style={{
                    height: Math.max(4, (cents / maxMonthCents) * 90),
                    backgroundColor: key === month ? colors.primary : colors.muted,
                  }}
                />
                <Text className="mt-1 font-sans text-[10px] text-muted-foreground">
                  {monthLabel(key).slice(0, 3)}
                </Text>
              </View>
            ))}
          </View>
        )}

        <Text className="mb-1 mt-5 font-sans text-sm font-medium text-foreground">
          Recent transactions
        </Text>
        {txns.isLoading ? (
          <>
            <TransactionRowSkeleton />
            <TransactionRowSkeleton delay={80} />
          </>
        ) : recent.length === 0 ? (
          <Text className="py-3 font-sans text-sm text-muted-foreground">
            Nothing in {category.name} yet this period.
          </Text>
        ) : (
          recent.map((t) => (
            <TransactionRow key={t.id} transaction={t} showCategory={false} />
          ))
        )}
        <Pressable
          accessibilityRole="button"
          onPress={() =>
            router.push({
              pathname: "/(app)/transactions",
              params: { categoryId: category.categoryId },
            })
          }
          className="items-center justify-center py-3 active:opacity-70"
          style={{ minHeight: MIN_TOUCH_TARGET }}
        >
          <Text className="font-sans text-sm font-semibold text-primary">See all →</Text>
        </Pressable>

        {/* Visible delete affordance (Gap 4 — swipe-to-delete on the list was
            the only delete path, with zero affordance). Destructive styling,
            same archive-confirmation copy as the list screen's swipe action. */}
        <View className="mt-6">
          <Button
            variant="danger"
            loading={archiveCategory.isPending}
            onPress={() => setConfirmDelete(true)}
          >
            Delete category
          </Button>
        </View>
      </ScrollView>

      {/* Move Money (cover) sheet */}
      <BottomSheet
        isOpen={coverOpen}
        onClose={() => {
          setCoverOpen(false);
          setCoverFromId(null);
          setCoverCents(null);
        }}
        snapPoints={[0.6, 0.9]}
      >
        <ScrollView className="flex-1 px-4" keyboardShouldPersistTaps="handled">
          <Text className="mb-1 font-sans text-lg font-semibold text-foreground">
            Move money into {category.icon ?? ""} {category.name}
          </Text>
          <Text className="mb-3 font-sans text-xs text-muted-foreground">
            Pulls budget from another category for {monthLabel(month)} — your total
            budget stays the same.
          </Text>
          <Text className="mb-1 font-sans text-sm font-medium text-foreground">From</Text>
          {sources.map((r) => {
            const left = r.budgetedCents - r.spentCents;
            const selected = r.categoryId === coverFromId;
            return (
              <Pressable
                key={r.categoryId}
                accessibilityRole="button"
                accessibilityLabel={`Move from ${r.name}`}
                onPress={() => setCoverFromId(r.categoryId)}
                className="flex-row items-center justify-between rounded-xl px-3 active:opacity-70"
                style={{
                  minHeight: MIN_TOUCH_TARGET,
                  backgroundColor: selected ? colors.muted : "transparent",
                  borderWidth: selected ? 1 : 0,
                  borderColor: colors.primary,
                }}
              >
                <Text className="flex-1 font-sans text-sm text-foreground" numberOfLines={1}>
                  {r.icon ?? "📊"} {r.name}
                </Text>
                <Text
                  className="font-sans text-xs"
                  style={{ color: left >= 0 ? colors.mutedForeground : colors.danger }}
                >
                  {formatCurrency(left)} left
                </Text>
              </Pressable>
            );
          })}
          <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">
            Amount
          </Text>
          <CurrencyInput valueCents={coverCents} onChangeCents={setCoverCents} />
          <View className="mt-5 pb-6">
            <Button
              onPress={() => {
                if (!coverFromId || !coverCents || coverCents <= 0 || cover.isPending) return;
                cover.mutate(
                  { fromCategoryId: coverFromId, toCategoryId: category.categoryId, amountCents: coverCents },
                  {
                    onSuccess: () => {
                      setCoverOpen(false);
                      setCoverFromId(null);
                      setCoverCents(null);
                    },
                  },
                );
              }}
              loading={cover.isPending}
              disabled={!coverFromId || !coverCents || coverCents <= 0}
            >
              {coverFrom && coverCents
                ? `Move ${formatCurrency(coverCents)} from ${coverFrom.name}`
                : "Move money"}
            </Button>
          </View>
        </ScrollView>
      </BottomSheet>

      {/* Delete (archive) confirmation */}
      <ActionSheet
        isOpen={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title={`Delete "${category.name}"? Its transactions keep their history.`}
        actions={[
          {
            label: "Delete Category",
            variant: "danger",
            onPress: () => {
              setConfirmDelete(false);
              archiveCategory.mutate(category.categoryId, { onSuccess: onDeleted });
            },
          },
        ]}
      />
    </Screen>
  );
}
