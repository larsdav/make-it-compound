import { memo, useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  View,
} from "react-native";
import { FlashList } from "@shopify/flash-list";
import { useLocalSearchParams, useRouter } from "expo-router";
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import {
  formatDate,
  parseApiDate,
  type Category,
  type Transaction,
  type TransactionsResponse,
} from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { trackEvent } from "@/lib/analytics";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { CategoryPickerSheet } from "@/components/CategoryPickerSheet";
import {
  ActionSheet,
  BottomSheet,
  Button,
  CurrencyInput,
  DateField,
  EmptyState,
  ErrorState,
  Input,
  TransactionRow,
  useToast,
} from "@/components/ui";
import { TransactionRowSkeleton, TransactionsSkeleton } from "@/components/skeletons";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

type ListItem = { kind: "header"; date: string } | { kind: "txn"; txn: Transaction };

/** Memo boundary for list rows: receives only stable callbacks + row data,
 *  so a parent re-render (pagination flags, sheet state) re-renders neither
 *  this wrapper nor the TransactionRow inside it. */
const TxnListRow = memo(function TxnListRow({
  txn,
  categoryName,
  categoryIcon,
  categoryColor,
  onOpen,
  onCategorize,
  onLongPress,
  selectMode,
  selected,
  onToggleSelect,
}: {
  txn: Transaction;
  categoryName: string | null;
  categoryIcon: string | null;
  categoryColor: string | null;
  onOpen: (id: string) => void;
  onCategorize: (txn: Transaction) => void;
  onLongPress: (id: string) => void;
  selectMode: boolean;
  selected: boolean;
  onToggleSelect: (id: string) => void;
}) {
  // Selection mode: a leading checkbox; tapping the row toggles it (no
  // navigation, no swipe-to-categorize).
  if (selectMode) {
    return (
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: selected }}
        accessibilityLabel={`Select ${txn.merchantName ?? txn.name}`}
        onPress={() => onToggleSelect(txn.id)}
        className="flex-row items-center bg-surface active:bg-muted"
      >
        <View
          className="ml-4 items-center justify-center rounded-full"
          style={{
            width: 22,
            height: 22,
            borderWidth: 2,
            borderColor: selected ? colors.primary : colors.border,
            backgroundColor: selected ? colors.primary : "transparent",
          }}
        >
          {selected ? <Text className="font-sans text-xs font-bold text-white">✓</Text> : null}
        </View>
        <View className="flex-1" pointerEvents="none">
          <TransactionRow
            transaction={txn}
            categoryName={categoryName}
            categoryIcon={categoryIcon}
            categoryColor={categoryColor}
          />
        </View>
      </Pressable>
    );
  }
  return (
    <TransactionRow
      transaction={txn}
      categoryName={categoryName}
      categoryIcon={categoryIcon}
      categoryColor={categoryColor}
      onPress={() => onOpen(txn.id)}
      onLongPress={() => onLongPress(txn.id)}
      onCategorize={() => onCategorize(txn)}
    />
  );
});

function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function headerLabel(date: string): string {
  const now = new Date();
  const today = isoDate(now);
  // Walk the calendar back one day instead of subtracting 24h — a fixed
  // 86,400,000ms step lands on the wrong date across DST transitions.
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  const yesterday = isoDate(y);
  if (date === today) return "Today";
  if (date === yesterday) return "Yesterday";
  const d = parseApiDate(date);
  const weekday = new Intl.DateTimeFormat("en-US", { weekday: "long" }).format(d);
  return `${weekday}, ${formatDate(date, "short")}`;
}

export default function TransactionsScreen() {
  const router = useRouter();
  const toast = useToast();
  const params = useLocalSearchParams<{ categoryId?: string }>();

  const [searchText, setSearchText] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [activeCategoryId, setActiveCategoryId] = useState<string | null>(
    params.categoryId ?? null,
  );
  const [dateSheetOpen, setDateSheetOpen] = useState(false);
  const [fromDate, setFromDate] = useState<Date | null>(null);
  const [toDate, setToDate] = useState<Date | null>(null);
  const [appliedRange, setAppliedRange] = useState<{ from?: string; to?: string }>({});
  const [categorizeTarget, setCategorizeTarget] = useState<Transaction | null>(null);

  // Multi-select (bulk actions) state.
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkCategorizeOpen, setBulkCategorizeOpen] = useState(false);
  const [bulkDeleteConfirm, setBulkDeleteConfirm] = useState(false);

  // Manual-create sheet state
  const [addOpen, setAddOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newAmountCents, setNewAmountCents] = useState<number | null>(null);
  const [newDate, setNewDate] = useState<Date>(new Date());
  const [newAccountId, setNewAccountId] = useState<string | null>(null);
  const [newCategory, setNewCategory] = useState<Category | null>(null);
  const [newNotes, setNewNotes] = useState("");
  const [newIsIncome, setNewIsIncome] = useState(false);
  const [newCategoryPickerOpen, setNewCategoryPickerOpen] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchText.trim()), 300);
    return () => clearTimeout(t);
  }, [searchText]);

  const filters = useMemo(
    () => ({
      q: debouncedSearch || undefined,
      category_id: activeCategoryId ?? undefined,
      from: appliedRange.from,
      to: appliedRange.to,
    }),
    [debouncedSearch, activeCategoryId, appliedRange],
  );
  const hasFilters = Boolean(filters.q || filters.category_id || filters.from || filters.to);

  const categoriesQuery = useQuery({
    queryKey: queryKeys.categories,
    queryFn: api.categories.list,
    staleTime: 10 * 60 * 1000,
  });
  // Active only — these feed the filter chips (offering). Resolution uses
  // the full list below so archived categories still label their history.
  const categories = useMemo(
    () => (categoriesQuery.data?.categories ?? []).filter((c) => !c.archivedAt),
    [categoriesQuery.data],
  );
  const catById = useMemo(
    () => new Map((categoriesQuery.data?.categories ?? []).map((c) => [c.id, c])),
    [categoriesQuery.data],
  );

  const listKey = queryKeys.transactions.list(filters);
  const txns = useInfiniteQuery({
    queryKey: listKey,
    queryFn: ({ pageParam }) =>
      api.transactions.list({ ...filters, limit: 50, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 2 * 60 * 1000,
    // Search/category/date filters change the query key in-place — keep the
    // previous results on screen while the new ones load instead of dropping
    // to a skeleton on every keystroke or chip tap.
    placeholderData: keepPreviousData,
  });

  const recategorize = useMutation({
    mutationFn: ({ id, categoryId }: { id: string; categoryId: string }) =>
      api.transactions.update(id, { categoryId }),
    onMutate: async ({ id, categoryId }) => {
      await queryClient.cancelQueries({ queryKey: listKey });
      const previous = queryClient.getQueryData(listKey);
      queryClient.setQueryData<{ pages: TransactionsResponse[]; pageParams: unknown[] }>(
        listKey,
        (old) =>
          old && {
            ...old,
            pages: old.pages.map((p) => ({
              ...p,
              transactions: p.transactions.map((t) =>
                t.id === id ? { ...t, categoryId } : t,
              ),
            })),
          },
      );
      return { previous };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(listKey, ctx.previous);
      toast.show({ message: messageForError(err), variant: "error" });
    },
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      trackEvent("transaction_categorized");
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      void queryClient.invalidateQueries({ queryKey: queryKeys.budget.all });
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: queryKeys.transactions.all }),
  });

  const exitSelectMode = useCallback(() => {
    setSelectMode(false);
    setSelectedIds(new Set());
  }, []);

  const bulk = useMutation({
    mutationFn: (
      body:
        | { op: "categorize"; ids: string[]; categoryId: string | null }
        | { op: "delete"; ids: string[] }
        | { op: "exclude"; ids: string[]; excluded: boolean },
    ) => api.transactions.bulk(body),
    onSuccess: (_data, vars) => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      const n = vars.ids.length;
      toast.show({
        message:
          vars.op === "delete"
            ? `Deleted ${n} transaction${n === 1 ? "" : "s"}.`
            : vars.op === "exclude"
              ? `${n} marked as one-off${n === 1 ? "" : "s"}.`
              : `${n} transaction${n === 1 ? "" : "s"} updated.`,
        variant: "success",
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.transactions.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      void queryClient.invalidateQueries({ queryKey: queryKeys.budget.all });
      exitSelectMode();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const enterSelectWith = useCallback((id: string) => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setSelectMode(true);
    setSelectedIds(new Set([id]));
  }, []);

  // Accounts for the manual-create sheet's account picker (manual rows still
  // need a home account — same requirement as the web create form).
  const accountsQuery = useQuery({
    queryKey: queryKeys.accounts,
    queryFn: api.accounts.list,
    enabled: addOpen,
    staleTime: 10 * 60 * 1000,
  });

  const createTxn = useMutation({
    mutationFn: () =>
      api.transactions.create({
        date: isoDate(newDate),
        name: newName.trim(),
        amount: ((newAmountCents ?? 0) / 100).toFixed(2),
        accountId: newAccountId ?? "",
        categoryId: newCategory?.id ?? null,
        notes: newNotes.trim(),
        isIncome: newIsIncome,
      }),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setAddOpen(false);
      setNewName("");
      setNewAmountCents(null);
      setNewDate(new Date());
      setNewCategory(null);
      setNewNotes("");
      setNewIsIncome(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.transactions.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      void queryClient.invalidateQueries({ queryKey: queryKeys.budget.all });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const items: ListItem[] = useMemo(() => {
    const flat = (txns.data?.pages ?? []).flatMap((p) => p.transactions);
    const out: ListItem[] = [];
    let lastDate: string | null = null;
    for (const t of flat) {
      if (t.date !== lastDate) {
        out.push({ kind: "header", date: t.date });
        lastDate = t.date;
      }
      out.push({ kind: "txn", txn: t });
    }
    return out;
  }, [txns.data]);

  const stickyIndices = useMemo(
    () => items.flatMap((it, i) => (it.kind === "header" ? [i] : [])),
    [items],
  );

  const clearFilters = useCallback(() => {
    setSearchText("");
    setActiveCategoryId(null);
    setAppliedRange({});
    setFromDate(null);
    setToDate(null);
  }, []);

  // Stable handlers + renderItem so memoized rows skip re-renders while the
  // list itself re-renders (pagination, refetch flags, sheet state).
  const openTxn = useCallback(
    (id: string) => router.push(`/(app)/transactions/${id}`),
    [router],
  );
  const categorizeTxn = useCallback((txn: Transaction) => setCategorizeTarget(txn), []);
  const renderItem = useCallback(
    ({ item }: { item: ListItem }) =>
      item.kind === "header" ? (
        <View className="bg-background px-4 py-1.5">
          <Text className="font-sans text-xs font-semibold uppercase text-muted-foreground">
            {headerLabel(item.date)}
          </Text>
        </View>
      ) : (
        <TxnListRow
          txn={item.txn}
          categoryName={item.txn.categoryId ? (catById.get(item.txn.categoryId)?.name ?? null) : null}
          categoryIcon={item.txn.categoryId ? (catById.get(item.txn.categoryId)?.icon ?? null) : null}
          categoryColor={item.txn.categoryId ? (catById.get(item.txn.categoryId)?.color ?? null) : null}
          onOpen={openTxn}
          onCategorize={categorizeTxn}
          onLongPress={enterSelectWith}
          selectMode={selectMode}
          selected={selectedIds.has(item.txn.id)}
          onToggleSelect={toggleSelect}
        />
      ),
    [catById, openTxn, categorizeTxn, enterSelectWith, selectMode, selectedIds, toggleSelect],
  );

  return (
    <Screen>
      {/* Selection action bar (multi-select) replaces search + filters. */}
      {selectMode ? (
        <View className="border-b border-border px-4 pb-2 pt-2" style={{ backgroundColor: colors.surface }}>
          <View className="flex-row items-center justify-between" style={{ minHeight: MIN_TOUCH_TARGET }}>
            <Text className="font-sans text-base font-semibold text-foreground">
              {selectedIds.size} selected
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Cancel selection"
              onPress={exitSelectMode}
              className="items-center justify-center px-2 active:opacity-70"
              style={{ minHeight: MIN_TOUCH_TARGET }}
            >
              <Text className="font-sans text-sm font-semibold text-primary">Done</Text>
            </Pressable>
          </View>
          <View className="mt-1 flex-row flex-wrap gap-2">
            <Chip
              label="Categorize"
              active={false}
              onPress={() => selectedIds.size > 0 && setBulkCategorizeOpen(true)}
            />
            <Chip
              label="Mark one-off"
              active={false}
              onPress={() =>
                selectedIds.size > 0 &&
                bulk.mutate({ op: "exclude", ids: [...selectedIds], excluded: true })
              }
            />
            <Chip
              label="Delete"
              active={false}
              onPress={() => selectedIds.size > 0 && setBulkDeleteConfirm(true)}
            />
          </View>
        </View>
      ) : (
      <>
      {/* Search */}
      <View className="px-4 pt-2">
        <View className="flex-row items-center gap-2">
          <View className="flex-1">
            <Input
              value={searchText}
              onChangeText={setSearchText}
              placeholder="🔍  Search transactions"
              inputMode="search"
              autoCorrect={false}
              returnKeyType="search"
            />
          </View>
          {items.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Select transactions"
              onPress={() => setSelectMode(true)}
              className="items-center justify-center active:opacity-70"
              style={{ minHeight: MIN_TOUCH_TARGET }}
            >
              <Text className="font-sans text-sm font-semibold text-primary">Select</Text>
            </Pressable>
          ) : null}
          {searchText.length > 0 ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Clear search"
              onPress={() => setSearchText("")}
              className="items-center justify-center active:opacity-70"
              style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET }}
            >
              <Text className="font-sans text-sm font-semibold text-primary">Clear</Text>
            </Pressable>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Add manual transaction"
              onPress={() => setAddOpen(true)}
              className="items-center justify-center active:opacity-70"
              style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET }}
            >
              <Text className="font-sans text-2xl font-semibold text-primary">＋</Text>
            </Pressable>
          )}
        </View>
      </View>

      {/* Filter chips */}
      <View className="py-2">
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 16, gap: 8 }}
        >
          <Chip
            label="All"
            active={activeCategoryId === null}
            onPress={() => setActiveCategoryId(null)}
          />
          <Chip
            label={appliedRange.from || appliedRange.to ? "Date range ✓" : "Date range"}
            active={Boolean(appliedRange.from || appliedRange.to)}
            onPress={() => setDateSheetOpen(true)}
          />
          {/* Server sentinel for category_id IS NULL — same filter the web
              transactions page exposes. */}
          <Chip
            label="Uncategorized"
            active={activeCategoryId === "uncategorized"}
            onPress={() =>
              setActiveCategoryId((cur) => (cur === "uncategorized" ? null : "uncategorized"))
            }
          />
          {categories.map((c) => (
            <Chip
              key={c.id}
              label={`${c.icon ?? ""} ${c.name}`.trim()}
              active={activeCategoryId === c.id}
              onPress={() =>
                setActiveCategoryId((cur) => (cur === c.id ? null : c.id))
              }
            />
          ))}
        </ScrollView>
      </View>
      </>
      )}

      {/* List */}
      {txns.isLoading ? (
        <TransactionsSkeleton />
      ) : txns.isError ? (
        <ErrorState onRetry={() => void txns.refetch()} />
      ) : items.length === 0 ? (
        hasFilters ? (
          <EmptyState
            icon="🔍"
            title={debouncedSearch ? `No transactions match "${debouncedSearch}"` : "No transactions match your filters"}
            body="Try a different search or clear the filters."
            action={{ label: "Clear Filters", onPress: clearFilters }}
          />
        ) : (
          <EmptyState
            icon="🧾"
            title="No transactions yet"
            body="Connect your bank to see transactions land here automatically."
            action={{ label: "Connect your bank", onPress: () => router.push("/(app)/accounts") }}
          />
        )
      ) : (
        <FlashList
          data={items}
          keyExtractor={(it) => (it.kind === "header" ? `h-${it.date}` : it.txn.id)}
          getItemType={(it) => it.kind}
          stickyHeaderIndices={stickyIndices}
          contentContainerStyle={{ paddingBottom: 24 }}
          onEndReachedThreshold={0.3}
          onEndReached={() => {
            if (txns.hasNextPage && !txns.isFetchingNextPage) void txns.fetchNextPage();
          }}
          refreshControl={
            <RefreshControl
              refreshing={txns.isRefetching && !txns.isFetchingNextPage}
              onRefresh={() => void txns.refetch()}
              tintColor={colors.primary}
            />
          }
          renderItem={renderItem}
          ListFooterComponent={
            txns.isFetchingNextPage ? (
              // Supplementary load — a spinner here augments existing content
              // rather than replacing the screen.
              <View className="items-center py-4">
                <ActivityIndicator color={colors.primary} />
              </View>
            ) : null
          }
        />
      )}

      {/* Date range sheet */}
      <BottomSheet isOpen={dateSheetOpen} onClose={() => setDateSheetOpen(false)} snapPoints={[0.55, 0.9]}>
        <View className="px-4">
          <Text className="mb-3 font-sans text-lg font-semibold text-foreground">Date range</Text>
          <DateField label="From" value={fromDate ?? new Date()} onChange={setFromDate} />
          <View className="mt-3">
            <DateField label="To" value={toDate ?? new Date()} onChange={setToDate} />
          </View>
          <View className="mt-5 flex-row gap-3 pb-6">
            <View className="flex-1">
              <Button
                variant="secondary"
                onPress={() => {
                  setFromDate(null);
                  setToDate(null);
                  setAppliedRange({});
                  setDateSheetOpen(false);
                }}
              >
                Reset
              </Button>
            </View>
            <View className="flex-1">
              <Button
                onPress={() => {
                  setAppliedRange({
                    from: fromDate ? isoDate(fromDate) : undefined,
                    to: toDate ? isoDate(toDate) : undefined,
                  });
                  setDateSheetOpen(false);
                }}
              >
                Apply
              </Button>
            </View>
          </View>
        </View>
      </BottomSheet>

      {/* Swipe-to-categorize picker */}
      <CategoryPickerSheet
        isOpen={categorizeTarget !== null}
        selectedId={categorizeTarget?.categoryId}
        onClose={() => setCategorizeTarget(null)}
        onSelect={(category: Category) => {
          if (categorizeTarget) {
            recategorize.mutate({ id: categorizeTarget.id, categoryId: category.id });
          }
          setCategorizeTarget(null);
        }}
      />

      {/* Bulk categorize picker (multi-select) */}
      <CategoryPickerSheet
        isOpen={bulkCategorizeOpen}
        onClose={() => setBulkCategorizeOpen(false)}
        onSelect={(category: Category) => {
          setBulkCategorizeOpen(false);
          bulk.mutate({ op: "categorize", ids: [...selectedIds], categoryId: category.id });
        }}
      />

      {/* Bulk delete confirmation */}
      <ActionSheet
        isOpen={bulkDeleteConfirm}
        onClose={() => setBulkDeleteConfirm(false)}
        title={`Delete ${selectedIds.size} transaction${selectedIds.size === 1 ? "" : "s"}? Only manually-added ones are removed — bank-synced transactions are kept.`}
        actions={[
          {
            label: "Delete",
            variant: "danger",
            onPress: () => {
              setBulkDeleteConfirm(false);
              bulk.mutate({ op: "delete", ids: [...selectedIds] });
            },
          },
        ]}
      />

      {/* Manual transaction create sheet */}
      <BottomSheet isOpen={addOpen} onClose={() => setAddOpen(false)} snapPoints={[0.75, 0.95]}>
        <ScrollView className="flex-1 px-4" keyboardShouldPersistTaps="handled">
          <Text className="mb-3 font-sans text-lg font-semibold text-foreground">
            Add a transaction
          </Text>
          <Input
            label="Description"
            value={newName}
            onChangeText={setNewName}
            placeholder="e.g. Farmers market"
            maxLength={200}
          />
          <View className="mt-3">
            <CurrencyInput
              label="Amount"
              valueCents={newAmountCents}
              onChangeCents={setNewAmountCents}
            />
          </View>
          <View className="mt-3 flex-row gap-2">
            <Chip
              label="Expense"
              active={!newIsIncome}
              onPress={() => setNewIsIncome(false)}
            />
            <Chip label="Income" active={newIsIncome} onPress={() => setNewIsIncome(true)} />
          </View>
          <View className="mt-4">
            <DateField label="Date" value={newDate} maximumDate={new Date()} onChange={setNewDate} />
          </View>
          <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">Account</Text>
          {accountsQuery.isLoading ? (
            <TransactionRowSkeleton />
          ) : (
            <View className="flex-row flex-wrap gap-2">
              {(accountsQuery.data?.accounts ?? []).map((a) => (
                <Chip
                  key={a.id}
                  label={a.mask ? `${a.name} ··${a.mask}` : a.name}
                  active={newAccountId === a.id}
                  onPress={() => setNewAccountId(a.id)}
                />
              ))}
            </View>
          )}
          <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">Category</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Pick a category"
            onPress={() => setNewCategoryPickerOpen(true)}
            className="flex-row items-center justify-between rounded-xl border px-3 active:opacity-70"
            style={{ minHeight: MIN_TOUCH_TARGET, borderColor: colors.border, backgroundColor: colors.surface }}
          >
            <Text className="font-sans text-sm text-foreground">
              {newCategory ? `${newCategory.icon ?? ""} ${newCategory.name}`.trim() : "Uncategorized"}
            </Text>
            <Text className="font-sans text-sm text-muted-foreground">›</Text>
          </Pressable>
          <View className="mt-3">
            <Input
              label="Notes (optional)"
              value={newNotes}
              onChangeText={setNewNotes}
              maxLength={500}
              multiline
            />
          </View>
          <View className="mt-5 pb-8">
            <Button
              onPress={() => createTxn.mutate()}
              loading={createTxn.isPending}
              disabled={
                newName.trim().length === 0 ||
                !newAmountCents ||
                newAmountCents <= 0 ||
                !newAccountId
              }
            >
              Save transaction
            </Button>
          </View>
        </ScrollView>
      </BottomSheet>

      {/* Category picker for the create sheet */}
      <CategoryPickerSheet
        isOpen={newCategoryPickerOpen}
        selectedId={newCategory?.id}
        onClose={() => setNewCategoryPickerOpen(false)}
        onSelect={(category: Category) => {
          setNewCategory(category);
          setNewCategoryPickerOpen(false);
        }}
      />
    </Screen>
  );
}

function Chip({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      className="items-center justify-center rounded-full px-4"
      style={{
        minHeight: MIN_TOUCH_TARGET - 8,
        backgroundColor: active ? colors.primary : colors.surface,
        borderWidth: 1,
        borderColor: active ? colors.primary : colors.border,
      }}
    >
      <Text
        className="font-sans text-sm font-medium"
        style={{ color: active ? colors.onPrimary : colors.foreground }}
        numberOfLines={1}
      >
        {label}
      </Text>
    </Pressable>
  );
}
