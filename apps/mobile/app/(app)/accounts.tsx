/**
 * Accounts list. Reads from /api/accounts. Balance numbers are
 * D1-cached server-side — no Plaid call on render.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, Text, View } from "react-native";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { ErrorView } from "@/components/ErrorView";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { listAccounts } from "@/api/endpoints";
import type { Account } from "@/api/types";
import { formatCurrency, formatRelativeTime } from "@/util/format";

interface Section {
  institutionName: string;
  accounts: Account[];
  totalCents: number;
}

export default function AccountsScreen() {
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [error,    setError]    = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await listAccounts();
      setAccounts(res.accounts);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load accounts.");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  const sections = useMemo<Section[]>(() => {
    if (!accounts) return [];
    const groups = new Map<string, Section>();
    for (const a of accounts) {
      const key = a.institutionName ?? "Manual";
      const sec = groups.get(key) ?? { institutionName: key, accounts: [], totalCents: 0 };
      sec.accounts.push(a);
      sec.totalCents += a.currentBalanceCents;
      groups.set(key, sec);
    }
    return Array.from(groups.values()).sort((a, b) =>
      a.institutionName.localeCompare(b.institutionName),
    );
  }, [accounts]);

  if (error) {
    return (
      <ScreenContainer>
        <View style={styles.errorWrap}>
          <ErrorView message={error} onRetry={() => void load()} />
        </View>
      </ScreenContainer>
    );
  }

  if (!accounts) {
    return (
      <ScreenContainer>
        <View style={styles.loadingWrap}>
          <ActivityIndicator color={colors.brand.green} />
        </View>
      </ScreenContainer>
    );
  }

  if (accounts.length === 0) {
    return (
      <ScreenContainer>
        <View style={styles.emptyWrap}>
          <Text style={[typography.h2, { color: colors.brand.green }]}>No accounts yet</Text>
          <Text style={[typography.body, { color: colors.text.secondary, marginTop: 8, textAlign: "center" }]}>
            Connect a bank or add a manual account from the web app to get started.
          </Text>
        </View>
      </ScreenContainer>
    );
  }

  return (
    <ScreenContainer>
      <FlatList
        data={sections}
        keyExtractor={(s) => s.institutionName}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={colors.brand.green}
          />
        }
        renderItem={({ item }) => (
          <View style={styles.section}>
            <View style={styles.sectionHead}>
              <Text style={[typography.caption, styles.sectionLabel]}>{item.institutionName}</Text>
              <Text style={[typography.caption, styles.sectionTotal]}>{formatCurrency(item.totalCents)}</Text>
            </View>
            <Card>
              {item.accounts.map((a, idx) => (
                <View
                  key={a.id}
                  testID={`account-row-${a.id}`}
                  style={[styles.row, idx > 0 && styles.rowDivider]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={[typography.body, styles.rowName]}>{a.name}</Text>
                    <Text style={[typography.caption, styles.rowMeta]}>
                      {a.subtype ?? a.type}
                      {a.mask ? ` · ••${a.mask}` : ""}
                      {a.balanceUpdatedAt ? ` · ${formatRelativeTime(a.balanceUpdatedAt)}` : ""}
                    </Text>
                  </View>
                  <Text
                    style={[
                      typography.bodyEmphasised,
                      styles.rowBalance,
                      a.currentBalanceCents < 0 && { color: colors.state.error },
                    ]}
                  >
                    {formatCurrency(a.currentBalanceCents)}
                  </Text>
                </View>
              ))}
            </Card>
          </View>
        )}
      />
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  list:        { paddingVertical: 16, gap: 16 },
  section:     { gap: 8 },
  sectionHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 4 },
  sectionLabel:{ color: colors.text.muted, textTransform: "uppercase", letterSpacing: 1 },
  sectionTotal:{ color: colors.text.secondary, fontVariant: ["tabular-nums"] },
  row:         { padding: 16, flexDirection: "row", alignItems: "center" },
  rowDivider:  { borderTopWidth: 1, borderTopColor: colors.surface.divider },
  rowName:     { color: colors.text.primary },
  rowMeta:     { color: colors.text.muted, marginTop: 2 },
  rowBalance:  { color: colors.text.primary, fontVariant: ["tabular-nums"] },
  loadingWrap: { flex: 1, justifyContent: "center", alignItems: "center" },
  emptyWrap:   { flex: 1, justifyContent: "center", alignItems: "center", padding: 32 },
  errorWrap:   { flex: 1, justifyContent: "center" },
});
