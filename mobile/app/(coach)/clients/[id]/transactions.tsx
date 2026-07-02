import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  View,
} from "react-native";
import { FlashList } from "@shopify/flash-list";
import { useLocalSearchParams } from "expo-router";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { formatCurrency, formatDate, parseApiDate, type Transaction } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { useDiscussionPoints } from "@/hooks/useDiscussionPoints";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import {
  BottomSheet,
  Button,
  Badge,
  CurrencyDisplay,
  DateField,
  EmptyState,
  ErrorState,
  Input,
  TransactionRow,
  useToast,
} from "@/components/ui";
import { TransactionsSkeleton } from "@/components/skeletons";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

type ListItem = { kind: "header"; date: string } | { kind: "txn"; txn: Transaction };

function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function headerLabel(date: string): string {
  const today = isoDate(new Date());
  const yesterday = isoDate(new Date(Date.now() - 86_400_000));
  if (date === today) return "Today";
  if (date === yesterday) return "Yesterday";
  const d = parseApiDate(date);
  const weekday = new Intl.DateTimeFormat("en-US", { weekday: "long" }).format(d);
  return `${weekday}, ${formatDate(date, "short")}`;
}

/**
 * Read-only coach view of one client's transactions — the consumer list
 * minus all mutations (no swipe actions, no recategorize). Tapping a row
 * opens a detail bottom sheet with an "Add to discussion" flag — a synced
 * (2026-07-01, useDiscussionPoints) note-to-self for the session; the
 * client never sees it.
 */
export default function ClientTransactionsScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const clientId = id ?? "";
  const toast = useToast();
  const discussionPoints = useDiscussionPoints(clientId);

  const [searchText, setSearchText] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [activeCategoryId, setActiveCategoryId] = useState<string | null>(null);
  const [dateSheetOpen, setDateSheetOpen] = useState(false);
  const [fromDate, setFromDate] = useState<Date | null>(null);
  const [toDate, setToDate] = useState<Date | null>(null);
  const [appliedRange, setAppliedRange] = useState<{ from?: string; to?: string }>({});
  const [detailTxn, setDetailTxn] = useState<Transaction | null>(null);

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

  // The CLIENT's categories — drives both the name/icon resolution on rows
  // and the filter chips (filtering by a coach-owned category id would never
  // match the client's transactions).
  const categoriesQuery = useQuery({
    queryKey: queryKeys.coach.clients.categories(clientId),
    queryFn: () => api.coach.getClientCategories(clientId),
    enabled: clientId.length > 0,
    staleTime: 10 * 60 * 1000,
  });
  const categories = useMemo(
    () => (categoriesQuery.data?.categories ?? []).filter((c) => !c.archivedAt),
    [categoriesQuery.data],
  );
  const catById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  const txns = useInfiniteQuery({
    queryKey: queryKeys.coach.clients.transactions(clientId, filters),
    queryFn: ({ pageParam }) =>
      api.coach.getClientTransactions(clientId, { ...filters, limit: 50, cursor: pageParam }),
    enabled: clientId.length > 0,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 2 * 60 * 1000,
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

  return (
    <Screen>
      <Header title="Client Transactions" />

      {/* Search */}
      <View className="px-4 pt-1">
        <Input
          value={searchText}
          onChangeText={setSearchText}
          placeholder="🔍  Search transactions"
          inputMode="search"
          autoCorrect={false}
          returnKeyType="search"
        />
      </View>

      {/* Filter chips */}
      <View className="py-2">
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 16, gap: 8 }}
        >
          <Chip label="All" active={activeCategoryId === null} onPress={() => setActiveCategoryId(null)} />
          <Chip
            label={appliedRange.from || appliedRange.to ? "Date range ✓" : "Date range"}
            active={Boolean(appliedRange.from || appliedRange.to)}
            onPress={() => setDateSheetOpen(true)}
          />
          {/* Server sentinel for category_id IS NULL — matches the consumer
              transactions screen + the web filter. */}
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
              onPress={() => setActiveCategoryId((cur) => (cur === c.id ? null : c.id))}
            />
          ))}
        </ScrollView>
      </View>

      {txns.isLoading ? (
        <TransactionsSkeleton />
      ) :txns.isError ? (
        <ErrorState onRetry={() => void txns.refetch()} />
      ) : items.length === 0 ? (
        hasFilters ? (
          <EmptyState
            icon="🔍"
            title="No transactions match your filters"
            body="Try a different search or clear the filters."
            action={{
              label: "Clear Filters",
              onPress: () => {
                setSearchText("");
                setActiveCategoryId(null);
                setAppliedRange({});
                setFromDate(null);
                setToDate(null);
              },
            }}
          />
        ) : (
          <EmptyState
            icon="🧾"
            title="No Transactions Yet"
            body="This client's transactions will appear here once their bank is connected."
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
          renderItem={({ item }) =>
            item.kind === "header" ? (
              <View className="bg-background px-4 py-1.5">
                <Text className="font-sans text-xs font-semibold uppercase text-muted-foreground">
                  {headerLabel(item.date)}
                </Text>
              </View>
            ) : (
              <TransactionRow
                transaction={item.txn}
                categoryName={item.txn.categoryId ? (catById.get(item.txn.categoryId)?.name ?? null) : null}
                categoryIcon={item.txn.categoryId ? (catById.get(item.txn.categoryId)?.icon ?? null) : null}
                categoryColor={item.txn.categoryId ? (catById.get(item.txn.categoryId)?.color ?? null) : null}
                onPress={() => setDetailTxn(item.txn)}
              />
            )
          }
          ListFooterComponent={
            txns.isFetchingNextPage ? (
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

      {/* Transaction detail sheet (read-only + local discussion flag) */}
      <BottomSheet isOpen={detailTxn !== null} onClose={() => setDetailTxn(null)} snapPoints={[0.5, 0.8]}>
        {detailTxn ? (
          <ScrollView className="flex-1 px-4">
            <View className="items-center pb-3">
              <Text className="font-sans text-base font-semibold text-foreground" numberOfLines={2}>
                {detailTxn.merchantName ?? detailTxn.name}
              </Text>
              <View className="mt-2">
                <CurrencyDisplay
                  amountCents={-detailTxn.amountCents}
                  colorCoded
                  showSign={detailTxn.amountCents < 0}
                  size="display"
                />
              </View>
              {detailTxn.pending ? (
                <View className="mt-2">
                  <Badge label="Pending" variant="warning" />
                </View>
              ) : null}
            </View>
            <DetailRow label="Date" value={formatDate(detailTxn.date)} />
            <DetailRow
              label="Category"
              value={
                detailTxn.categoryId
                  ? (catById.get(detailTxn.categoryId)?.name ?? "Category")
                  : "Uncategorized"
              }
            />
            <DetailRow label="Description" value={detailTxn.name} />
            {detailTxn.notes ? <DetailRow label="Client's note" value={detailTxn.notes} /> : null}
            <View className="mt-5 pb-6">
              <Button
                variant={discussionPoints.isFlagged("transaction", detailTxn.id) ? "secondary" : "primary"}
                onPress={() => {
                  const wasFlagged = discussionPoints.isFlagged("transaction", detailTxn.id);
                  discussionPoints.toggle(
                    "transaction",
                    detailTxn.id,
                    detailTxn.merchantName ?? detailTxn.name,
                    `${formatCurrency(Math.abs(detailTxn.amountCents))} · ${formatDate(detailTxn.date)}`,
                  );
                  toast.show({
                    message: wasFlagged
                      ? "Removed from your discussion list."
                      : "Flagged for your coaching session.",
                    variant: "info",
                  });
                  setDetailTxn(null);
                }}
              >
                {discussionPoints.isFlagged("transaction", detailTxn.id)
                  ? "Remove from discussion"
                  : "Add to discussion"}
              </Button>
            </View>
          </ScrollView>
        ) : null}
      </BottomSheet>
    </Screen>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <View className="flex-row items-start justify-between border-b border-border py-3">
      <Text className="font-sans text-sm text-muted-foreground">{label}</Text>
      <Text className="ml-4 flex-1 text-right font-sans text-sm text-foreground">{value}</Text>
    </View>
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
