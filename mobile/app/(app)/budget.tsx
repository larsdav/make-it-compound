import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, RefreshControl, ScrollView, Switch, Text, View } from "react-native";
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
  parseApiDate,
  type BudgetsResponse,
  type Category,
  type Transaction,
} from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { trackEvent } from "@/lib/analytics";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import {
  ActionSheet,
  BottomSheet,
  BudgetProgressBar,
  Button,
  Card,
  CategoryCard,
  CurrencyInput,
  DateField,
  EmptyState,
  ErrorState,
  Input,
  Skeleton,
  TransactionRow,
  useToast,
  type BudgetCategoryView,
} from "@/components/ui";
import { BudgetSkeleton, TransactionRowSkeleton } from "@/components/skeletons";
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

interface CategorySheetProps {
  category: BudgetCategoryView;
  month: string; // YYYY-MM
  onClose: () => void;
  onSaveTarget: (categoryId: string, cents: number) => void;
  /** Open the cover flow with this category as the destination. */
  onCover: () => void;
  /** Flip budgets.rollover for this envelope (absent when the row has no
   *  persisted budget yet — set a target first). */
  onToggleRollover?: (rollover: boolean) => void;
}

/** Per-category detail sheet: recent transactions, target edit, savings
 *  target (sinking fund), 6-month trend. */
function CategorySheet({ category, month, onClose, onSaveTarget, onCover, onToggleRollover }: CategorySheetProps) {
  const router = useRouter();
  const toast = useToast();
  // The editable target is the RAW monthly amount — budgetedCents is the
  // envelope (target + rollover). Prefilling the envelope would silently
  // inflate the target by the rollover on every save.
  const targetCents = category.budgetedCents - (category.rolloverCents ?? 0);
  const [draftCents, setDraftCents] = useState<number | null>(targetCents);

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

  return (
    <View className="flex-1 px-4">
      <View className="flex-row items-center gap-2 pb-3">
        <Text className="text-2xl">{category.icon ?? "📊"}</Text>
        <Text className="flex-1 font-sans text-lg font-semibold text-foreground" numberOfLines={1}>
          {category.name}
        </Text>
      </View>
      <ScrollView className="flex-1" showsVerticalScrollIndicator={false}>
        <Text className="mb-1 font-sans text-sm font-medium text-foreground">Monthly target</Text>
        <CurrencyInput
          valueCents={draftCents}
          onChangeCents={setDraftCents}
          onBlur={() => {
            if (draftCents !== null && draftCents !== targetCents) {
              onSaveTarget(category.categoryId, draftCents);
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
        {onToggleRollover ? (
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
              onValueChange={(v) => onToggleRollover(v)}
              trackColor={{ true: colors.primary }}
            />
          </View>
        ) : null}
        <View className="mt-3">
          <Button variant="ghost" size="sm" onPress={onCover}>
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
          onPress={() => {
            onClose();
            router.push({
              pathname: "/(app)/transactions",
              params: { categoryId: category.categoryId },
            });
          }}
          className="items-center justify-center py-3 active:opacity-70"
          style={{ minHeight: MIN_TOUCH_TARGET }}
        >
          <Text className="font-sans text-sm font-semibold text-primary">See all →</Text>
        </Pressable>
      </ScrollView>
    </View>
  );
}

export default function BudgetScreen() {
  const router = useRouter();
  const toast = useToast();
  const bm = useBudgetMethod();
  const [pyfRefreshing, setPyfRefreshing] = useState(false);
  const currentMonth = currentMonthKey();
  const [month, setMonth] = useState(currentMonth);
  const [openCategoryId, setOpenCategoryId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null);
  const [dismissedInsights, setDismissedInsights] = useState<Set<string>>(new Set());
  const [addOpen, setAddOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newIcon, setNewIcon] = useState<string>(ICON_CHOICES[0] ?? "💰");
  const [newTargetCents, setNewTargetCents] = useState<number | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editCents, setEditCents] = useState<number | null>(null);
  const [coverTargetId, setCoverTargetId] = useState<string | null>(null);
  const [coverFromId, setCoverFromId] = useState<string | null>(null);
  const [coverCents, setCoverCents] = useState<number | null>(null);

  const monthParam = `${month}-01`;
  const budgetKey = queryKeys.budget.month(month);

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

  const saveTarget = useMutation({
    mutationFn: ({ categoryId, cents }: { categoryId: string; cents: number }) =>
      api.budget.put({ items: [{ categoryId, month: monthParam, amountCents: cents }] }),
    onMutate: async ({ categoryId, cents }) => {
      await queryClient.cancelQueries({ queryKey: budgetKey });
      const previous = queryClient.getQueryData<BudgetsResponse>(budgetKey);
      queryClient.setQueryData<BudgetsResponse>(budgetKey, (old) => {
        if (!old) return old;
        const exists = old.budgets.some((b) => b.categoryId === categoryId);
        return {
          ...old,
          budgets: exists
            ? old.budgets.map((b) =>
                b.categoryId === categoryId ? { ...b, amountCents: cents } : b,
              )
            : [
                ...old.budgets,
                {
                  // Placeholder id until the refetch lands the real row —
                  // the rollover toggle is hidden for rows without a
                  // server id, so this is never PATCHed.
                  id: `pending-${categoryId}`,
                  categoryId,
                  month: monthParam,
                  amountCents: cents,
                  rollover: false,
                  rolloverCents: 0,
                  spentCents: 0,
                  previousMonthSpentCents: 0,
                },
              ],
        };
      });
      return { previous };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(budgetKey, ctx.previous);
      toast.show({ message: messageForError(err), variant: "error" });
    },
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      trackEvent("budget_category_edited");
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: budgetKey }),
  });

  const archiveCategory = useMutation({
    mutationFn: (id: string) => api.categories.update(id, { archived: true }),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void queryClient.invalidateQueries({ queryKey: queryKeys.categories });
      void queryClient.invalidateQueries({ queryKey: queryKeys.budget.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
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

  const setRollover = useMutation({
    mutationFn: ({ budgetId, rollover }: { budgetId: string; rollover: boolean }) =>
      api.budget.setRollover(budgetId, rollover),
    onMutate: async ({ budgetId, rollover }) => {
      await queryClient.cancelQueries({ queryKey: budgetKey });
      const previous = queryClient.getQueryData<BudgetsResponse>(budgetKey);
      queryClient.setQueryData<BudgetsResponse>(budgetKey, (old) =>
        old
          ? { ...old, budgets: old.budgets.map((b) => (b.id === budgetId ? { ...b, rollover } : b)) }
          : old,
      );
      return { previous };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(budgetKey, ctx.previous);
      toast.show({ message: messageForError(err), variant: "error" });
    },
    onSuccess: (_data, { rollover }) => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      toast.show({ message: rollover ? "Rollover enabled." : "Rollover disabled.", variant: "success" });
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: budgetKey }),
  });

  const cover = useMutation({
    mutationFn: (vars: { fromCategoryId: string; toCategoryId: string; amountCents: number }) =>
      api.budget.cover({ month: monthParam, ...vars }),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setCoverTargetId(null);
      setCoverFromId(null);
      setCoverCents(null);
      void queryClient.invalidateQueries({ queryKey: budgetKey });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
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
  const openCategory = rows.find((r) => r.categoryId === openCategoryId) ?? null;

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
      <View className="flex-row items-center justify-between px-4 py-2">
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
                  style={{ marginBottom: 12 }}
                >
                  {insights.map((r) => (
                    <View
                      key={r.categoryId}
                      className="mr-3 flex-row items-center gap-2 rounded-2xl px-4 py-3"
                      style={{ backgroundColor: colors.warningSurface }}
                    >
                      <Text className="font-sans text-sm" style={{ color: colors.warning }}>
                        You&apos;re {Math.round(calcPercentUsed(r.spentCents, r.budgetedCents))}%
                        through {r.name} with {daysLeft} days left
                      </Text>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel="Dismiss insight"
                        onPress={() =>
                          setDismissedInsights((s) => new Set([...s, r.categoryId]))
                        }
                        className="items-center justify-center"
                        style={{ minHeight: MIN_TOUCH_TARGET, minWidth: 32 }}
                      >
                        <Text style={{ color: colors.warning }}>✕</Text>
                      </Pressable>
                    </View>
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
                  onPress={() => setOpenCategoryId(item.categoryId)}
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

      {/* Category detail sheet */}
      <BottomSheet isOpen={openCategory !== null} onClose={() => setOpenCategoryId(null)} snapPoints={[0.6, 0.9]}>
        {openCategory ? (
          <CategorySheet
            category={openCategory}
            month={month}
            onClose={() => setOpenCategoryId(null)}
            onSaveTarget={onSaveTarget}
            onCover={() => {
              setCoverTargetId(openCategory.categoryId);
              setOpenCategoryId(null);
            }}
            onToggleRollover={
              openCategory.budgetId
                ? (rollover) =>
                    setRollover.mutate({ budgetId: openCategory.budgetId!, rollover })
                : undefined
            }
          />
        ) : null}
      </BottomSheet>

      {/* Cover (move money between envelopes) sheet */}
      <BottomSheet
        isOpen={coverTargetId !== null}
        onClose={() => {
          setCoverTargetId(null);
          setCoverFromId(null);
          setCoverCents(null);
        }}
        snapPoints={[0.6, 0.9]}
      >
        {coverTargetId ? (
          (() => {
            const target = rows.find((r) => r.categoryId === coverTargetId);
            const sources = rows.filter((r) => r.categoryId !== coverTargetId);
            const from = sources.find((r) => r.categoryId === coverFromId) ?? null;
            return (
              <ScrollView className="flex-1 px-4" keyboardShouldPersistTaps="handled">
                <Text className="mb-1 font-sans text-lg font-semibold text-foreground">
                  Move money into {target?.icon ?? ""} {target?.name ?? "this envelope"}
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
                      cover.mutate({
                        fromCategoryId: coverFromId,
                        toCategoryId: coverTargetId,
                        amountCents: coverCents,
                      });
                    }}
                    loading={cover.isPending}
                    disabled={!coverFromId || !coverCents || coverCents <= 0}
                  >
                    {from && coverCents
                      ? `Move ${formatCurrency(coverCents)} from ${from.name}`
                      : "Move money"}
                  </Button>
                </View>
              </ScrollView>
            );
          })()
        ) : null}
      </BottomSheet>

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

      {/* Delete (archive) confirmation */}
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
