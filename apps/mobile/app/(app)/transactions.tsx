/**
 * Transactions list — cursor-paginated infinite scroll with filters,
 * search, and a bulk-select mode.
 *
 *   Tap a row → /tx/[id] detail
 *   Long-press → enter bulk mode
 *   Bulk mode → checkboxes + "Categorize" / "Delete" footer
 *   Top bar → Search input + filter chip
 *   Filter chip → opens sheet (account, category)
 *
 * The negative-cents income sign convention is honored: income shows
 * positive + green, expense shows positive + default text color.
 */

import { useCallback, useMemo, useState } from "react";
import {
  ActivityIndicator, FlatList, Keyboard, Pressable, RefreshControl,
  StyleSheet, Text, TextInput, View,
} from "react-native";
import { Stack, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { MerchantAvatar } from "@/components/MerchantAvatar";
import { Button } from "@/components/Button";
import { ErrorView } from "@/components/ErrorView";
import { Sheet } from "@/components/Sheet";
import { CategorySheet } from "@/components/CategorySheet";
import { ListRow } from "@/components/ListRow";
import { EmptyState } from "@/components/EmptyState";
import { SkeletonList } from "@/components/Skeleton";
import { toast } from "@/components/Toast";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { fontFamily } from "@/theme/fonts";
import {
  listTransactions, bulkCategorize, bulkDelete,
} from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import type { Transaction } from "@/api/types";
import { useAccounts } from "@/hooks/useAccounts";
import { useCategories } from "@/hooks/useCategories";
import { formatCurrency, formatDate } from "@/util/format";
import { selectionHaptic, successHaptic } from "@/util/haptics";
import { useQueryClient } from "@tanstack/react-query";

interface Filters {
  q?: string;
  accountId?: string;
  categoryId?: string;
}

export default function TransactionsScreen() {
  const router = useRouter();
  const qc     = useQueryClient();
  const [filters,  setFilters]  = useState<Filters>({});
  const [filterOpen, setFilterOpen] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [catSheetOpen, setCatSheetOpen] = useState(false);

  const filtersForKey = {
    q:          filters.q,
    accountId:  filters.accountId,
    categoryId: filters.categoryId,
  };

  const query = useInfiniteQuery({
    queryKey: qk.transactions.list(filtersForKey),
    queryFn:  ({ pageParam }) =>
      listTransactions({ ...filters, limit: 50, cursor: pageParam as string | undefined }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

  const rows = useMemo<Transaction[]>(
    () => query.data?.pages.flatMap((p) => p.transactions) ?? [],
    [query.data],
  );

  const inBulk = selected.size > 0;

  const onLongPress = useCallback((id: string) => {
    selectionHaptic();
    setSelected((s) => { const next = new Set(s); next.add(id); return next; });
  }, []);

  const togglePick = useCallback((id: string) => {
    selectionHaptic();
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  const exitBulk = useCallback(() => setSelected(new Set()), []);

  const bulkRecategorize = useCallback((categoryId: string | null) => {
    const ids = Array.from(selected);
    bulkCategorize(ids, categoryId)
      .then(() => {
        successHaptic();
        toast.success(`Recategorized ${ids.length}`);
        exitBulk();
        qc.invalidateQueries({ queryKey: ["transactions"] });
      })
      .catch((e) => toast.error(e?.message ?? "Couldn't update transactions"));
  }, [selected, qc, exitBulk]);

  const bulkRemove = useCallback(() => {
    const ids = Array.from(selected);
    bulkDelete(ids)
      .then(() => {
        successHaptic();
        toast.success(`Deleted ${ids.length}`);
        exitBulk();
        qc.invalidateQueries({ queryKey: ["transactions"] });
      })
      .catch((e) => toast.error(e?.message ?? "Couldn't delete (manual only)"));
  }, [selected, qc, exitBulk]);

  if (query.isError && rows.length === 0) {
    return (
      <ScreenContainer>
        <View style={styles.centered}>
          <ErrorView message={query.error?.message ?? "Couldn't load activity."} onRetry={() => query.refetch()} />
        </View>
      </ScreenContainer>
    );
  }

  return (
    <ScreenContainer>
      <Stack.Screen
        options={{
          headerShown: true,
          title: "Activity",
          headerRight: () => (
            <Pressable
              hitSlop={12}
              onPress={() => router.push("/(app)/tx/new")}
              accessibilityLabel="Add transaction"
              testID="tx-add"
              style={({ pressed }) => [styles.addBtn, pressed && styles.pressed]}
            >
              <Ionicons name="add" size={22} color={colors.text.inverse} />
            </Pressable>
          ),
        }}
      />
      {/* Search + filter chip row */}
      <View style={styles.topBar}>
        <View style={styles.searchWrap}>
          <Ionicons name="search" size={17} color={colors.text.muted} />
          <TextInput
            testID="tx-search"
            style={styles.search}
            placeholder="Search merchants…"
            placeholderTextColor={colors.text.muted}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            onSubmitEditing={(e) => { setFilters((f) => ({ ...f, q: e.nativeEvent.text || undefined })); Keyboard.dismiss(); }}
            defaultValue={filters.q ?? ""}
          />
        </View>
        <Pressable
          testID="tx-filter-button"
          onPress={() => setFilterOpen(true)}
          style={({ pressed }) => [styles.filterChip, hasActiveFilter(filters) && styles.filterChipActive, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel="Open filters"
        >
          <Ionicons name="options-outline" size={16} color={hasActiveFilter(filters) ? colors.text.inverse : colors.brand.green} />
          <Text style={[typography.captionStrong, { color: hasActiveFilter(filters) ? colors.text.inverse : colors.brand.green }]}>
            {chipLabel(filters)}
          </Text>
        </Pressable>
      </View>

      {query.isLoading && rows.length === 0 ? (
        <View style={styles.skeletonWrap}>
          <SkeletonList rows={7} />
        </View>
      ) : rows.length === 0 ? (
        <EmptyState
          title="No Transactions Yet"
          body="Connect a bank from Accounts to start syncing transactions, or add a manual one."
        />
      ) : (
        <FlatList
          testID="tx-list"
          data={rows}
          keyExtractor={(t) => t.id}
          contentContainerStyle={styles.list}
          // Perf: every TxRow is the same approximate height. getItemLayout
          // skips per-row measurement so scrolling 5k+ rows stays smooth.
          // 80 = txCard 14 padding * 2 + two text rows + gap (~52) + 8 gap
          // between cards from contentContainerStyle.list.gap.
          getItemLayout={(_, index) => ({ length: 80, offset: 80 * index, index })}
          initialNumToRender={12}
          maxToRenderPerBatch={10}
          windowSize={7}
          removeClippedSubviews
          refreshControl={
            <RefreshControl
              refreshing={query.isRefetching && !query.isFetchingNextPage}
              onRefresh={() => query.refetch()}
              tintColor={colors.brand.green}
            />
          }
          onEndReachedThreshold={0.4}
          onEndReached={() => { if (query.hasNextPage && !query.isFetchingNextPage) query.fetchNextPage(); }}
          ListFooterComponent={
            query.isFetchingNextPage ? (
              <View style={styles.footer}><ActivityIndicator color={colors.brand.green} /></View>
            ) : null
          }
          renderItem={({ item }) => (
            <TxRow
              tx={item}
              selected={selected.has(item.id)}
              bulkMode={inBulk}
              onPress={() => {
                if (inBulk) togglePick(item.id);
                else router.push({ pathname: "/(app)/tx/[id]", params: { id: item.id } });
              }}
              onLongPress={() => onLongPress(item.id)}
            />
          )}
        />
      )}

      {/* Bulk action footer */}
      {inBulk ? (
        <View style={styles.bulkBar} testID="tx-bulk-bar">
          <Text style={[typography.bodyEmphasised, { color: colors.text.inverse }]}>
            {selected.size} selected
          </Text>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Button
              label="Categorize"
              variant="secondary"
              onPress={() => setCatSheetOpen(true)}
              testID="tx-bulk-categorize"
            />
            <Button
              label="Delete"
              variant="secondary"
              onPress={bulkRemove}
              testID="tx-bulk-delete"
            />
            <Button label="Cancel" variant="ghost" onPress={exitBulk} />
          </View>
        </View>
      ) : null}

      {/* Filter sheet */}
      <FilterSheet
        visible={filterOpen}
        onClose={() => setFilterOpen(false)}
        filters={filters}
        onApply={(next) => { setFilters(next); setFilterOpen(false); }}
      />

      {/* Bulk categorize sheet */}
      <CategorySheet
        visible={catSheetOpen}
        onClose={() => setCatSheetOpen(false)}
        onSelect={bulkRecategorize}
        testID="tx-bulk-category-sheet"
      />
    </ScreenContainer>
  );
}

function TxRow({ tx, selected, bulkMode, onPress, onLongPress }: {
  tx: Transaction; selected: boolean; bulkMode: boolean; onPress: () => void; onLongPress: () => void;
}) {
  const isIncome = tx.amountCents < 0;
  const display  = -tx.amountCents > 0 ? -tx.amountCents : tx.amountCents;
  const merchant = tx.merchantName ?? tx.name;
  // Single coherent label so VoiceOver reads "Coffee, $4.50, May 20"
  // instead of focusing each Text node separately.
  const a11yLabel = `${merchant}, ${isIncome ? "received " : ""}${formatCurrency(display)}, ${formatDate(tx.date)}${tx.pending ? ", pending" : ""}`;
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={350}
      testID={`tx-row-${tx.id}`}
      accessibilityRole="button"
      accessibilityLabel={a11yLabel}
      accessibilityHint={bulkMode ? (selected ? "Tap to deselect" : "Tap to select") : "Tap to view details, long-press to select multiple"}
      accessibilityState={{ selected }}
    >
      <Card style={[styles.txCard, selected && styles.txCardSelected]}>
        <View style={styles.txHead}>
          {bulkMode ? (
            <View style={[styles.checkbox, selected && styles.checkboxOn]}>
              {selected ? <Text style={styles.checkmark}>✓</Text> : null}
            </View>
          ) : (
            <MerchantAvatar logoUrl={tx.logoUrl} name={merchant} size={36} style={styles.txAvatar} />
          )}
          <Text style={[typography.bodyEmphasised, styles.txMerchant]} numberOfLines={1}>{merchant}</Text>
          <Text style={[typography.bodyEmphasised, styles.txAmount, isIncome && { color: colors.state.success }]}>
            {isIncome ? "+" : ""}{formatCurrency(display)}
          </Text>
        </View>
        <Text style={[typography.caption, styles.txMeta]}>
          {formatDate(tx.date)}{tx.pending ? " · Pending" : ""}
        </Text>
      </Card>
    </Pressable>
  );
}

function FilterSheet({
  visible, onClose, filters, onApply,
}: { visible: boolean; onClose: () => void; filters: Filters; onApply: (f: Filters) => void }) {
  const { data: accounts }   = useAccounts();
  const { data: categories } = useCategories();
  const [draft, setDraft] = useState(filters);

  return (
    <Sheet visible={visible} onClose={onClose}>
      <Text style={[typography.h2, { color: colors.brand.green, marginBottom: 12 }]}>Filters</Text>

      <Text style={[typography.caption, styles.filterLabel]}>Account</Text>
      <Card style={{ marginBottom: 16 }}>
        <ListRow title="All Accounts" onPress={() => setDraft((d) => ({ ...d, accountId: undefined }))}
          right={draft.accountId == null ? <Text style={styles.activeMark}>✓</Text> : null} />
        {(accounts ?? []).map((a, idx) => (
          <ListRow
            key={a.id}
            title={a.name}
            subtitle={a.institutionName ?? ""}
            onPress={() => setDraft((d) => ({ ...d, accountId: a.id }))}
            right={draft.accountId === a.id ? <Text style={styles.activeMark}>✓</Text> : null}
            divider={idx >= 0}
          />
        ))}
      </Card>

      <Text style={[typography.caption, styles.filterLabel]}>Category</Text>
      <Card style={{ marginBottom: 16 }}>
        <ListRow title="All Categories" onPress={() => setDraft((d) => ({ ...d, categoryId: undefined }))}
          right={draft.categoryId == null ? <Text style={styles.activeMark}>✓</Text> : null} />
        {(categories ?? []).filter((c) => !c.archivedAt).slice(0, 12).map((c, idx) => (
          <ListRow
            key={c.id}
            title={c.name}
            onPress={() => setDraft((d) => ({ ...d, categoryId: c.id }))}
            right={draft.categoryId === c.id ? <Text style={styles.activeMark}>✓</Text> : null}
            divider={idx >= 0}
          />
        ))}
      </Card>

      <Button label="Apply Filters" onPress={() => onApply(draft)} testID="tx-filter-apply" />
      {(draft.accountId || draft.categoryId || draft.q) ? (
        <View style={{ marginTop: 8 }}>
          <Button label="Clear All" variant="ghost" onPress={() => onApply({})} />
        </View>
      ) : null}
    </Sheet>
  );
}

function chipLabel(f: Filters): string {
  const count = (f.accountId ? 1 : 0) + (f.categoryId ? 1 : 0);
  if (count === 0) return "Filter";
  return `Filter (${count})`;
}

function hasActiveFilter(f: Filters): boolean {
  return Boolean(f.accountId || f.categoryId);
}

const styles = StyleSheet.create({
  topBar:      { flexDirection: "row", paddingTop: 16, gap: 8 },
  searchWrap:  {
    flex: 1, height: 46, paddingHorizontal: 12, borderRadius: 12,
    backgroundColor: colors.surface.card, borderWidth: 1, borderColor: colors.surface.border,
    flexDirection: "row", alignItems: "center", gap: 8,
  },
  search:      {
    flex: 1, color: colors.text.primary, fontSize: 15, fontFamily: fontFamily.regular,
    paddingVertical: 0,
  },
  filterChip:  {
    height: 46, paddingHorizontal: 14, borderRadius: 12, gap: 6,
    flexDirection: "row", alignItems: "center", justifyContent: "center",
    backgroundColor: colors.surface.card, borderWidth: 1, borderColor: colors.surface.border,
  },
  filterChipActive: { backgroundColor: colors.brand.green, borderColor: colors.brand.green },
  addBtn:      {
    width: 34, height: 34, borderRadius: 17, marginRight: 12,
    backgroundColor: colors.brand.green, alignItems: "center", justifyContent: "center",
  },
  pressed:     { opacity: 0.8 },
  list:        { paddingVertical: 12, gap: 8 },
  txCard:      { padding: 14 },
  txCardSelected: { borderColor: colors.brand.green, borderWidth: 1.5 },
  txHead:      { flexDirection: "row", alignItems: "center", gap: 10 },
  txAvatar:    { marginRight: 2 },
  txMerchant:  { flex: 1, color: colors.text.primary },
  txAmount:    { color: colors.text.primary, fontVariant: ["tabular-nums"] },
  txMeta:      { color: colors.text.muted, marginTop: 4, paddingLeft: 0 },
  footer:      { paddingVertical: 16, alignItems: "center" },
  centered:    { flex: 1, justifyContent: "center", alignItems: "center", paddingTop: 16 },
  skeletonWrap:{ paddingTop: 12 },
  bulkBar:     {
    position: "absolute", left: 16, right: 16, bottom: 16,
    backgroundColor: colors.brand.green, padding: 12, borderRadius: 16,
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    shadowColor: "#000", shadowOpacity: 0.2, shadowRadius: 12, shadowOffset: { width: 0, height: 6 },
    elevation: 8,
  },
  checkbox:    {
    width: 22, height: 22, borderRadius: 6, borderWidth: 1.5,
    borderColor: colors.surface.border, alignItems: "center", justifyContent: "center",
  },
  checkboxOn:  { backgroundColor: colors.brand.green, borderColor: colors.brand.green },
  checkmark:   { color: colors.text.inverse, fontSize: 14, fontWeight: "700" },
  filterLabel: { color: colors.text.muted, textTransform: "uppercase", letterSpacing: 1, marginBottom: 6 },
  activeMark:  { color: colors.brand.green, fontSize: 20 },
});
