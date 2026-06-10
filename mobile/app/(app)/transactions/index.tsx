import { useCallback, useEffect, useMemo, useState } from "react";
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
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import DateTimePicker from "@react-native-community/datetimepicker";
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
  BottomSheet,
  Button,
  EmptyState,
  ErrorState,
  Input,
  SkeletonRow,
  TransactionRow,
  useToast,
} from "@/components/ui";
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
  const categories = useMemo(
    () => (categoriesQuery.data?.categories ?? []).filter((c) => !c.archivedAt),
    [categoriesQuery.data],
  );
  const catById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  const listKey = queryKeys.transactions.list(filters);
  const txns = useInfiniteQuery({
    queryKey: listKey,
    queryFn: ({ pageParam }) =>
      api.transactions.list({ ...filters, limit: 50, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 2 * 60 * 1000,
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

  return (
    <Screen>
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
          ) : null}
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

      {/* List */}
      {txns.isLoading ? (
        <View>
          {[...Array(10).keys()].map((i) => (
            <SkeletonRow key={i} />
          ))}
        </View>
      ) : txns.isError ? (
        <ErrorState onRetry={() => void txns.refetch()} />
      ) : items.length === 0 ? (
        hasFilters ? (
          <EmptyState
            icon="🔍"
            title={debouncedSearch ? `No transactions match "${debouncedSearch}"` : "No transactions match your filters"}
            body="Try a different search or clear the filters."
            action={{ label: "Clear filters", onPress: clearFilters }}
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
                onPress={() => router.push(`/(app)/transactions/${item.txn.id}`)}
                onCategorize={() => setCategorizeTarget(item.txn)}
              />
            )
          }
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
          <Text className="mb-1 font-sans text-sm font-medium text-foreground">From</Text>
          <DateTimePicker
            value={fromDate ?? new Date()}
            mode="date"
            onChange={(_e, d) => {
              if (d) setFromDate(d);
            }}
          />
          <Text className="mb-1 mt-3 font-sans text-sm font-medium text-foreground">To</Text>
          <DateTimePicker
            value={toDate ?? new Date()}
            mode="date"
            onChange={(_e, d) => {
              if (d) setToDate(d);
            }}
          />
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
        style={{ color: active ? "#FFFFFF" : colors.foreground }}
        numberOfLines={1}
      >
        {label}
      </Text>
    </Pressable>
  );
}
