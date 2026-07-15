import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  View,
} from "react-native";
import { FlashList } from "@shopify/flash-list";
import type { FlashListRef } from "@shopify/flash-list";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useScrollToTop } from "@react-navigation/native";
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import {
  formatDate,
  parseApiDate,
  type Account,
  type Category,
  type Transaction,
  type TransactionsResponse,
} from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { trackEvent } from "@/lib/analytics";
import { messageForError } from "@/lib/errors/messages";
import { findBulkSuggestion } from "@/lib/bulk-suggestion";
import { dismissMerchant, loadDismissedMerchants } from "@/lib/suggestion-dismissals";
import { Screen } from "@/components/layout/Screen";
import { CategoryPickerSheet } from "@/components/CategoryPickerSheet";
import { SuggestedTransfersCard } from "@/components/SuggestedTransfersCard";
import { SmartSearchSection } from "@/components/transactions/SmartSearchSection";
import { SmartSearchExampleChips } from "@/components/transactions/SmartSearchExampleChips";
import { isSmartSearchEligible } from "@/components/transactions/smart-search";
import { ReceiptInboxCard } from "@/components/transactions/ReceiptInboxCard";
import {
  ActionSheet,
  BottomSheet,
  Button,
  Chip,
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
  // Smart-search example chips show only while the search box is focused
  // AND empty (item 3 of the smart-search affordance).
  const [searchFocused, setSearchFocused] = useState(false);
  const [activeCategoryId, setActiveCategoryId] = useState<string | null>(
    params.categoryId ?? null,
  );
  const [dateSheetOpen, setDateSheetOpen] = useState(false);
  const [fromDate, setFromDate] = useState<Date | null>(null);
  const [toDate, setToDate] = useState<Date | null>(null);
  const [appliedRange, setAppliedRange] = useState<{ from?: string; to?: string }>({});
  const [categorizeTarget, setCategorizeTarget] = useState<Transaction | null>(null);

  // Account filter — client-side filter over loaded pages.
  const [accountFilterOpen, setAccountFilterOpen] = useState(false);
  const [activeAccountId, setActiveAccountId] = useState<string | null>(null);

  // Category filter sheet — replaces the old per-category chip row with ONE
  // "Category" chip (mirrors the Account-filter sheet pattern below).
  const [categoryFilterOpen, setCategoryFilterOpen] = useState(false);

  // Multi-select (bulk actions) state.
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkCategorizeOpen, setBulkCategorizeOpen] = useState(false);
  const [bulkDeleteConfirm, setBulkDeleteConfirm] = useState(false);

  // Bulk suggestion — category picker for the suggestion banner, plus the
  // persisted ✕-dismissals (per merchant, SecureStore-backed) so a dismissed
  // suggestion stays gone across app opens.
  const [suggestionPickerOpen, setSuggestionPickerOpen] = useState(false);
  const [dismissedMerchants, setDismissedMerchants] = useState<Set<string>>(new Set());
  useEffect(() => {
    void loadDismissedMerchants().then(setDismissedMerchants);
  }, []);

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

  // ── Scroll-position refs ────────────────────────────────────────────────
  // We store the scroll offset in a ref (not state) so tracking it doesn't
  // trigger re-renders on every scroll frame. The FlashList ref is typed as
  // `FlashList<ListItem>` — scrollToOffset is available on the public API.
  const listRef = useRef<FlashListRef<ListItem>>(null);
  const scrollOffsetRef = useRef<number>(0);
  // True while the user is actively pulling-to-refresh; we must NOT restore
  // position when the user herself dragged down to reset the list.
  const isUserRefreshingRef = useRef<boolean>(false);

  // useScrollToTop (expo-router / react-navigation): tapping the active tab
  // scrolls the list back to the top. FlashList's ref shape exposes
  // scrollToOffset but not the scroll() method react-navigation expects, so
  // we wrap it in a plain object with the expected `scrollToTop` shim.
  const scrollToTopRef = useRef<{ scrollToTop: () => void }>({
    scrollToTop: () => listRef.current?.scrollToOffset({ offset: 0, animated: true }),
  });
  useScrollToTop(scrollToTopRef);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchText.trim()), 300);
    return () => clearTimeout(t);
  }, [searchText]);

  // Server-side filters (change the query key).
  const serverFilters = useMemo(
    () => ({
      q: debouncedSearch || undefined,
      category_id: activeCategoryId ?? undefined,
      from: appliedRange.from,
      to: appliedRange.to,
    }),
    [debouncedSearch, activeCategoryId, appliedRange],
  );
  const hasServerFilters = Boolean(
    serverFilters.q || serverFilters.category_id || serverFilters.from || serverFilters.to,
  );
  const hasFilters = hasServerFilters || Boolean(activeAccountId);

  // 24-month hot window: transactions older than this are archived to R2 and
  // drop out of the interactive list on BOTH platforms (the list reads the hot
  // D1 table only — see specs/data-lifecycle-and-retention.md). When the user
  // sets a date range whose newest bound predates the cutoff, the empty result
  // is expected — the rows exist in cold storage. Mobile has no export (web-only
  // non-goal), so we point them to the web app. Mirrors HOT_WINDOW_MONTHS in
  // src/workers/cron/daily.ts + the web transactions page.
  const HOT_WINDOW_MONTHS = 24;
  const rangeIsArchived = useMemo(() => {
    const upper = appliedRange.to ?? appliedRange.from;
    if (!upper) return false;
    const now = new Date();
    const cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - HOT_WINDOW_MONTHS, 1))
      .toISOString().slice(0, 10);
    return upper < cutoff;
  }, [appliedRange]);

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

  const listKey = queryKeys.transactions.list(serverFilters);
  const txns = useInfiniteQuery({
    queryKey: listKey,
    queryFn: ({ pageParam }) =>
      api.transactions.list({ ...serverFilters, limit: 50, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 2 * 60 * 1000,
    // Search/category/date filters change the query key in-place — keep the
    // previous results on screen while the new ones load instead of dropping
    // to a skeleton on every keystroke or chip tap.
    placeholderData: keepPreviousData,
  });

  // Accounts — always loaded (not just when addOpen) so the account filter
  // chip can show names without waiting for the sheet to open.
  const accountsQuery = useQuery({
    queryKey: queryKeys.accounts,
    queryFn: api.accounts.list,
    staleTime: 10 * 60 * 1000,
  });
  const accounts: Account[] = accountsQuery.data?.accounts ?? [];
  const accountById = useMemo(
    () => new Map(accounts.map((a) => [a.id, a])),
    [accounts],
  );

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
      setNewAccountId(null);
      setNewCategory(null);
      setNewNotes("");
      setNewIsIncome(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.transactions.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      void queryClient.invalidateQueries({ queryKey: queryKeys.budget.all });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  // All flat transactions from loaded pages (pre-account-filter).
  const flatTxns: Transaction[] = useMemo(
    () => (txns.data?.pages ?? []).flatMap((p) => p.transactions),
    [txns.data],
  );

  // Client-side account filter applied over already-loaded data.
  const filteredTxns: Transaction[] = useMemo(() => {
    if (!activeAccountId) return flatTxns;
    return flatTxns.filter((t) => t.accountId === activeAccountId);
  }, [flatTxns, activeAccountId]);

  const items: ListItem[] = useMemo(() => {
    const out: ListItem[] = [];
    let lastDate: string | null = null;
    for (const t of filteredTxns) {
      if (t.date !== lastDate) {
        out.push({ kind: "header", date: t.date });
        lastDate = t.date;
      }
      out.push({ kind: "txn", txn: t });
    }
    return out;
  }, [filteredTxns]);

  const stickyIndices = useMemo(
    () => items.flatMap((it, i) => (it.kind === "header" ? [i] : [])),
    [items],
  );

  // Bulk merchant suggestion — computed over all loaded pages (not just
  // the account-filtered view so the suggestion is merchant-accurate).
  // Dismissed merchants are skipped, surfacing the next-best candidate.
  const suggestion = useMemo(
    () => findBulkSuggestion(txns.data?.pages ?? [], dismissedMerchants),
    [txns.data, dismissedMerchants],
  );

  // IDs of all currently visible (account-filtered) transactions — used for
  // the "Select All" action in multi-select mode. A sibling member's rows are
  // included: bulk categorize / one-off are household-wide; bulk delete stays
  // owner-only server-side and silently skips them.
  const visibleTxnIds = useMemo(
    () => items.flatMap((it) => (it.kind === "txn" ? [it.txn.id] : [])),
    [items],
  );

  const selectAll = useCallback(() => {
    setSelectedIds(new Set(visibleTxnIds));
  }, [visibleTxnIds]);

  const deselectAll = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  const clearFilters = useCallback(() => {
    setSearchText("");
    setActiveCategoryId(null);
    setActiveAccountId(null);
    setAppliedRange({});
    setFromDate(null);
    setToDate(null);
  }, []);

  // Shared by the focused-empty example chips and the smart-results
  // empty-state example chips — both just refill the search box.
  const selectExampleQuery = useCallback((query: string) => {
    setSearchText(query);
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

  // ── Scroll position callbacks ─────────────────────────────────────────────
  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      scrollOffsetRef.current = e.nativeEvent.contentOffset.y;
    },
    [],
  );

  // After a background refetch completes (not user-pull-to-refresh), restore
  // the saved scroll offset so the list doesn't jump to the top.
  const prevIsRefetching = useRef(false);
  useEffect(() => {
    const wasRefetching = prevIsRefetching.current;
    const isNowDone = wasRefetching && !txns.isRefetching;
    prevIsRefetching.current = txns.isRefetching;

    if (isNowDone && !isUserRefreshingRef.current) {
      // Restore position only if the list still has enough content; if the
      // result set shrank (e.g. filter changed) don't over-scroll.
      const savedOffset = scrollOffsetRef.current;
      if (savedOffset > 0) {
        // Defer one frame so FlashList has committed the new data.
        requestAnimationFrame(() => {
          listRef.current?.scrollToOffset({ offset: savedOffset, animated: false });
        });
      }
    }
    if (!txns.isRefetching) {
      isUserRefreshingRef.current = false;
    }
  }, [txns.isRefetching]);

  const activeAccountName = activeAccountId ? (accountById.get(activeAccountId)?.name ?? null) : null;
  // Real category currently selected (excludes the "uncategorized" sentinel,
  // which keeps its own dedicated structural chip).
  const activeCategory =
    activeCategoryId && activeCategoryId !== "uncategorized"
      ? categories.find((c) => c.id === activeCategoryId)
      : null;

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
            {/* Select All / Deselect All */}
            {selectedIds.size < visibleTxnIds.length ? (
              <Chip
                label={`Select all (${visibleTxnIds.length})`}
                selected={false}
                onPress={selectAll}
              />
            ) : (
              <Chip
                label="Deselect all"
                selected={false}
                onPress={deselectAll}
              />
            )}
            <Chip
              label="Categorize"
              selected={false}
              onPress={() => selectedIds.size > 0 && setBulkCategorizeOpen(true)}
            />
            <Chip
              label="Mark one-off"
              selected={false}
              onPress={() =>
                selectedIds.size > 0 &&
                bulk.mutate({ op: "exclude", ids: [...selectedIds], excluded: true })
              }
            />
            <Chip
              label="Delete"
              selected={false}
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
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setSearchFocused(false)}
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

      {/* Smart-search example chips — focused + empty search box only. */}
      {searchFocused && searchText.length === 0 ? (
        <SmartSearchExampleChips onSelect={selectExampleQuery} />
      ) : null}

      {/* Filter chips */}
      <View className="py-2">
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 16, gap: 8 }}
        >
          <Chip
            label="All"
            selected={activeCategoryId === null}
            onPress={() => setActiveCategoryId(null)}
          />
          <Chip
            label={appliedRange.from || appliedRange.to ? "Date range ✓" : "Date range"}
            selected={Boolean(appliedRange.from || appliedRange.to)}
            onPress={() => setDateSheetOpen(true)}
          />
          {/* Account filter chip — opens the account picker sheet. */}
          <Chip
            label={activeAccountId ? (activeAccountName ?? "Account") : "Account"}
            selected={Boolean(activeAccountId)}
            onPress={() => setAccountFilterOpen(true)}
          />
          {/* Server sentinel for category_id IS NULL — same filter the web
              transactions page exposes. */}
          <Chip
            label="Uncategorized"
            selected={activeCategoryId === "uncategorized"}
            onPress={() =>
              setActiveCategoryId((cur) => (cur === "uncategorized" ? null : "uncategorized"))
            }
          />
          {/* Category filter — ONE chip opening a picker sheet (replaces the
              old per-category chip row), mirroring the Account-filter sheet. */}
          <Chip
            label={activeCategory ? `${activeCategory.icon ?? ""} ${activeCategory.name}`.trim() : "Category"}
            selected={Boolean(activeCategory)}
            onPress={() => setCategoryFilterOpen(true)}
          />
        </ScrollView>
      </View>
      </>
      )}

      {/* Receipt inbox — capture-first receipts awaiting a confirmed
          transaction match (migration 0139). Always mounted (its own compact
          "Add receipt" row shows even with an empty inbox); sits above the
          list, below the search/filter chips. */}
      <ReceiptInboxCard />

      {/* List */}
      {txns.isLoading ? (
        <TransactionsSkeleton />
      ) : txns.isError ? (
        <ErrorState onRetry={() => void txns.refetch()} />
      ) : items.length === 0 ? (
        rangeIsArchived ? (
          <EmptyState
            icon="🗄️"
            title="These transactions are archived"
            body="Transactions older than 24 months move to long-term storage and aren't shown here. Their monthly totals stay in your reports, and you can download the detail from makeitcompound.com."
            action={{ label: "Clear Filters", onPress: clearFilters }}
          />
        ) : hasFilters ? (
          isSmartSearchEligible(debouncedSearch) ? (
            // The plain (substring) filter found nothing, but the query
            // looks specific enough for the smart pipeline to still find a
            // semantic/date/amount match — keep the smart-search affordance
            // reachable instead of dead-ending on a flat empty state.
            // Scrollable (unlike the plain EmptyState) so the section below
            // the message is never clipped off-screen.
            <ScrollView
              contentContainerStyle={{ flexGrow: 1, paddingBottom: 24 }}
              keyboardShouldPersistTaps="handled"
            >
              <View className="items-center px-8 pb-6 pt-12">
                <Text className="mb-4 text-5xl">🔍</Text>
                <Text className="mb-2 text-center font-sans text-lg font-semibold text-foreground">
                  {`No transactions match "${debouncedSearch}"`}
                </Text>
                <Text className="mb-4 text-center font-sans text-sm text-muted-foreground">
                  Try a different search, clear the filters, or try smart search below.
                </Text>
                <Button variant="secondary" size="md" onPress={clearFilters}>
                  Clear Filters
                </Button>
              </View>
              <SmartSearchSection
                query={debouncedSearch}
                onOpenTransaction={openTxn}
                onExampleSelect={selectExampleQuery}
              />
            </ScrollView>
          ) : (
            <EmptyState
              icon="🔍"
              title={debouncedSearch ? `No transactions match "${debouncedSearch}"` : "No transactions match your filters"}
              body="Try a different search or clear the filters."
              action={{ label: "Clear Filters", onPress: clearFilters }}
            />
          )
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
          ref={listRef}
          data={items}
          keyExtractor={(it) => (it.kind === "header" ? `h-${it.date}` : it.txn.id)}
          getItemType={(it) => it.kind}
          stickyHeaderIndices={stickyIndices}
          contentContainerStyle={{ paddingBottom: 24 }}
          onEndReachedThreshold={0.3}
          onEndReached={() => {
            if (txns.hasNextPage && !txns.isFetchingNextPage) void txns.fetchNextPage();
          }}
          onScroll={onScroll}
          scrollEventThrottle={16}
          refreshControl={
            <RefreshControl
              refreshing={txns.isRefetching && !txns.isFetchingNextPage}
              onRefresh={() => {
                // Mark this as a user-initiated pull-to-refresh so we do NOT
                // restore the scroll offset after the refetch completes.
                isUserRefreshingRef.current = true;
                void txns.refetch();
              }}
              tintColor={colors.primary}
            />
          }
          renderItem={renderItem}
          ListHeaderComponent={
            selectMode ? null : (
              <>
                {/* Web-parity: the SuggestedTransfersCard review inbox sits
                    above the list (renders itself only when the pairing
                    engine has suggestions). */}
                <SuggestedTransfersCard />
                {suggestion ? (
                  <SuggestionBanner
                    merchant={suggestion.merchant}
                    count={suggestion.ids.length}
                    onApply={() => setSuggestionPickerOpen(true)}
                    onDismiss={() => {
                      // Persisted per merchant (SecureStore) — the banner
                      // never resurfaces for this merchant; the next-best
                      // candidate (if any) takes its place.
                      const merchant = suggestion.merchant;
                      setDismissedMerchants((s) => new Set(s).add(merchant));
                      void dismissMerchant(merchant);
                      void Haptics.selectionAsync();
                    }}
                  />
                ) : null}
              </>
            )
          }
          ListFooterComponent={
            <>
              {txns.isFetchingNextPage ? (
                // Supplementary load — a spinner here augments existing
                // content rather than replacing the screen.
                <View className="items-center py-4">
                  <ActivityIndicator color={colors.primary} />
                </View>
              ) : null}
              {/* Smart search — sits under the plain filtered results, only
                  once pagination has settled and only outside select mode
                  (the search box itself is hidden there). */}
              {!selectMode && !txns.isFetchingNextPage ? (
                <SmartSearchSection
                  query={debouncedSearch}
                  onOpenTransaction={openTxn}
                  onExampleSelect={selectExampleQuery}
                />
              ) : null}
            </>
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

      {/* Account filter sheet */}
      <BottomSheet isOpen={accountFilterOpen} onClose={() => setAccountFilterOpen(false)} snapPoints={[0.5, 0.75]}>
        <View className="px-4">
          <Text className="mb-3 font-sans text-lg font-semibold text-foreground">Filter by account</Text>
          <View className="flex-row flex-wrap gap-2 pb-6">
            <Chip
              label="All accounts"
              selected={activeAccountId === null}
              onPress={() => {
                setActiveAccountId(null);
                setAccountFilterOpen(false);
              }}
            />
            {accounts.map((a) => (
              <Chip
                key={a.id}
                label={a.mask ? `${a.name} ··${a.mask}` : a.name}
                selected={activeAccountId === a.id}
                onPress={() => {
                  setActiveAccountId(a.id);
                  setAccountFilterOpen(false);
                }}
              />
            ))}
          </View>
        </View>
      </BottomSheet>

      {/* Category filter sheet — same pattern as the Account-filter sheet
          above; replaces the old always-visible per-category chip row. */}
      <BottomSheet isOpen={categoryFilterOpen} onClose={() => setCategoryFilterOpen(false)} snapPoints={[0.5, 0.8]}>
        <View className="px-4">
          <Text className="mb-3 font-sans text-lg font-semibold text-foreground">Filter by category</Text>
          <View className="flex-row flex-wrap gap-2 pb-6">
            <Chip
              label="All categories"
              selected={activeCategoryId === null}
              onPress={() => {
                setActiveCategoryId(null);
                setCategoryFilterOpen(false);
              }}
            />
            {categories.map((c) => (
              <Chip
                key={c.id}
                label={`${c.icon ?? ""} ${c.name}`.trim()}
                selected={activeCategoryId === c.id}
                onPress={() => {
                  setActiveCategoryId(c.id);
                  setCategoryFilterOpen(false);
                }}
              />
            ))}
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

      {/* Suggestion banner bulk-categorize picker */}
      <CategoryPickerSheet
        isOpen={suggestionPickerOpen}
        onClose={() => setSuggestionPickerOpen(false)}
        onSelect={(category: Category) => {
          setSuggestionPickerOpen(false);
          if (suggestion) {
            // Use the bulk endpoint to categorize all uncategorized txns for
            // this merchant AND create a rule so future ones land in the right
            // bucket.  The bulk op handles the categorize; a follow-up update
            // on the first id with createRule:true writes the merchant rule.
            bulk.mutate(
              { op: "categorize", ids: suggestion.ids, categoryId: category.id },
              {
                onSuccess: () => {
                  // Write the merchant rule from the first transaction so
                  // future syncs auto-categorize this merchant.
                  if (suggestion.ids[0]) {
                    void api.transactions.update(suggestion.ids[0], {
                      categoryId: category.id,
                      createRule: true,
                    }).catch(() => {
                      // Rule creation is best-effort — categorization already
                      // succeeded via the bulk op above.
                    });
                  }
                },
              },
            );
          }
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
      <BottomSheet
        isOpen={addOpen}
        onClose={() => {
          setAddOpen(false);
          setNewName("");
          setNewAmountCents(null);
          setNewDate(new Date());
          setNewAccountId(null);
          setNewCategory(null);
          setNewNotes("");
          setNewIsIncome(false);
        }}
        snapPoints={[0.75, 0.95]}
      >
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
              selected={!newIsIncome}
              onPress={() => setNewIsIncome(false)}
            />
            <Chip label="Income" selected={newIsIncome} onPress={() => setNewIsIncome(true)} />
          </View>
          <View className="mt-4">
            <DateField label="Date" value={newDate} maximumDate={new Date()} onChange={setNewDate} />
          </View>
          <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">Account</Text>
          {accountsQuery.isLoading ? (
            <TransactionRowSkeleton />
          ) : (
            <View className="flex-row flex-wrap gap-2">
              {accounts.map((a) => (
                <Chip
                  key={a.id}
                  label={a.mask ? `${a.name} ··${a.mask}` : a.name}
                  selected={newAccountId === a.id}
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

// ── Suggestion banner ────────────────────────────────────────────────────────

function SuggestionBanner({
  merchant,
  count,
  onApply,
  onDismiss,
}: {
  merchant: string;
  count: number;
  onApply: () => void;
  onDismiss: () => void;
}) {
  return (
    <View
      className="mx-4 mt-3 mb-1 flex-row items-center justify-between rounded-2xl px-4 py-3"
      style={{ backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}
    >
      <View className="mr-3 flex-1">
        <Text className="font-sans text-sm font-semibold text-foreground" numberOfLines={1}>
          {count} uncategorized from {merchant}
        </Text>
        <Text className="mt-0.5 font-sans text-xs text-muted-foreground">
          Categorize all at once
        </Text>
      </View>
      <View className="flex-row items-center gap-2">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Categorize all ${merchant} transactions`}
          onPress={onApply}
          className="items-center justify-center rounded-full px-3 py-1 active:opacity-70"
          style={{ backgroundColor: colors.primary }}
        >
          <Text className="font-sans text-xs font-semibold" style={{ color: colors.onPrimary }}>
            Categorize all
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Dismiss suggestion"
          onPress={onDismiss}
          className="items-center justify-center active:opacity-70"
          style={{ minWidth: MIN_TOUCH_TARGET, minHeight: MIN_TOUCH_TARGET }}
        >
          <Text className="font-sans text-base text-muted-foreground">✕</Text>
        </Pressable>
      </View>
    </View>
  );
}
