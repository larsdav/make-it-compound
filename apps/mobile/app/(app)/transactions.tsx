/**
 * Transactions list with infinite scroll via the API's cursor pagination.
 * One page = 50 rows; loadMore is triggered when the user scrolls into
 * the last ~10 visible items.
 *
 * Sign convention (from CLAUDE.md / actions.ts): income is a NEGATIVE
 * `amount_cents`. We flip the displayed sign + color accordingly.
 */

import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator, FlatList, RefreshControl, StyleSheet, Text, View,
} from "react-native";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { ErrorView } from "@/components/ErrorView";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { listTransactions } from "@/api/endpoints";
import type { Transaction } from "@/api/types";
import { formatCurrency, formatDate } from "@/util/format";

export default function TransactionsScreen() {
  const [rows,       setRows]       = useState<Transaction[]>([]);
  const [cursor,     setCursor]     = useState<string | null>(null);
  const [exhausted,  setExhausted]  = useState(false);
  const [loading,    setLoading]    = useState(true);
  const [error,      setError]      = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const loadFirstPage = useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      const res = await listTransactions({ limit: 50 });
      setRows(res.transactions);
      setCursor(res.nextCursor);
      setExhausted(res.nextCursor === null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load activity.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadFirstPage(); }, [loadFirstPage]);

  const loadMore = useCallback(async () => {
    if (!cursor || exhausted || loading) return;
    try {
      const res = await listTransactions({ limit: 50, cursor });
      setRows((prev) => [...prev, ...res.transactions]);
      setCursor(res.nextCursor);
      setExhausted(res.nextCursor === null);
    } catch {
      // Silent — user can pull-to-refresh to retry.
    }
  }, [cursor, exhausted, loading]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await loadFirstPage();
    setRefreshing(false);
  }, [loadFirstPage]);

  if (error && rows.length === 0) {
    return (
      <ScreenContainer>
        <View style={styles.errorWrap}>
          <ErrorView message={error} onRetry={() => void loadFirstPage()} />
        </View>
      </ScreenContainer>
    );
  }

  if (loading && rows.length === 0) {
    return (
      <ScreenContainer>
        <View style={styles.loadingWrap}>
          <ActivityIndicator color={colors.brand.green} />
        </View>
      </ScreenContainer>
    );
  }

  return (
    <ScreenContainer>
      <FlatList
        data={rows}
        keyExtractor={(t) => t.id}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={colors.brand.green}
          />
        }
        onEndReachedThreshold={0.4}
        onEndReached={loadMore}
        ListFooterComponent={
          !exhausted ? (
            <View style={styles.footer}>
              <ActivityIndicator color={colors.brand.green} />
            </View>
          ) : null
        }
        renderItem={({ item }) => <TransactionRow tx={item} />}
      />
    </ScreenContainer>
  );
}

function TransactionRow({ tx }: { tx: Transaction }) {
  // Income is stored as negative cents server-side; flip the display.
  const isIncome      = tx.amountCents < 0;
  const displayCents  = -tx.amountCents;
  const merchant      = tx.merchantName ?? tx.name;

  return (
    <Card style={styles.txCard}>
      <View style={styles.txHead}>
        <Text style={[typography.bodyEmphasised, styles.txMerchant]} numberOfLines={1}>
          {merchant}
        </Text>
        <Text
          style={[
            typography.bodyEmphasised,
            styles.txAmount,
            isIncome && { color: colors.state.success },
          ]}
        >
          {isIncome ? "+" : ""}{formatCurrency(displayCents)}
        </Text>
      </View>
      <Text style={[typography.caption, styles.txMeta]}>
        {formatDate(tx.date)}
        {tx.pending ? " · Pending" : ""}
      </Text>
    </Card>
  );
}

const styles = StyleSheet.create({
  list:    { paddingVertical: 16, gap: 8 },
  txCard:  { padding: 14 },
  txHead:  { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  txMerchant: { flex: 1, color: colors.text.primary, marginRight: 12 },
  txAmount:   { color: colors.text.primary, fontVariant: ["tabular-nums"] },
  txMeta:     { color: colors.text.muted, marginTop: 4 },
  footer:     { paddingVertical: 16, alignItems: "center" },
  loadingWrap:{ flex: 1, justifyContent: "center", alignItems: "center" },
  errorWrap:  { flex: 1, justifyContent: "center" },
});
