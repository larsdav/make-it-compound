/**
 * Account detail. Shows current + available balance, last sync time,
 * connection type (Plaid vs manual). For manual accounts, lets the user
 * rename / edit / delete. For Plaid, lets them refresh balance.
 */

import { Alert, ScrollView, StyleSheet, Text, View } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { Button } from "@/components/Button";
import { ErrorView } from "@/components/ErrorView";
import { SkeletonCard, SkeletonBlock } from "@/components/Skeleton";
import { ListRow } from "@/components/ListRow";
import { toast } from "@/components/Toast";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { listAccounts, deleteAccount, refreshPlaidBalance } from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import { formatCurrency, formatRelativeTime } from "@/util/format";
import { successHaptic } from "@/util/haptics";

export default function AccountDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const qc     = useQueryClient();

  // We fetch the full accounts list and pick — saves a per-account
  // endpoint for v1. Once /api/accounts/[id] GET lands we'll switch.
  const query = useQuery({
    queryKey: qk.accounts.all,
    queryFn:  () => listAccounts().then((r) => r.accounts),
  });

  const account = (query.data ?? []).find((a) => a.id === id);

  const refreshMut = useMutation({
    mutationFn: () => refreshPlaidBalance(account!.plaidItemId!),
    onSuccess: () => {
      successHaptic();
      toast.success("Balance refreshed");
      qc.invalidateQueries({ queryKey: qk.accounts.all });
    },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't refresh"),
  });

  const deleteMut = useMutation({
    mutationFn: () => deleteAccount(id!),
    onSuccess: () => {
      toast.success("Account deleted");
      qc.invalidateQueries({ queryKey: qk.accounts.all });
      router.back();
    },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't delete"),
  });

  if (query.isError) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Account" }} />
        <View style={styles.errorWrap}>
          <ErrorView message={query.error?.message ?? "Couldn't load account"} onRetry={() => query.refetch()} />
        </View>
      </ScreenContainer>
    );
  }

  if (query.isLoading || !account) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Account" }} />
        <View style={styles.skel}>
          <SkeletonBlock width="60%" height={26} />
          <View style={{ height: 8 }} />
          <SkeletonBlock width="40%" height={36} />
          <View style={{ height: 24 }} />
          <SkeletonCard lines={3} />
        </View>
      </ScreenContainer>
    );
  }

  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: true, title: account.name }} />
      <ScrollView contentContainerStyle={styles.content}>
        <View>
          <Text style={[typography.h1, { color: colors.brand.green }]}>{account.name}</Text>
          {account.institutionName ? (
            <Text style={[typography.body, { color: colors.text.secondary, marginTop: 4 }]}>
              {account.institutionName}{account.mask ? ` ••${account.mask}` : ""}
            </Text>
          ) : null}
          <Text style={[typography.display, styles.amount, account.currentBalanceCents < 0 && { color: colors.state.error }]}>
            {formatCurrency(account.currentBalanceCents)}
          </Text>
          {account.availableBalanceCents !== null && account.availableBalanceCents !== account.currentBalanceCents ? (
            <Text style={[typography.caption, { color: colors.text.muted, marginTop: 4 }]}>
              {formatCurrency(account.availableBalanceCents)} available
            </Text>
          ) : null}
        </View>

        <Card>
          <ListRow
            title="Type"
            subtitle={`${account.type}${account.subtype ? ` · ${account.subtype}` : ""}`}
          />
          <ListRow
            title="Connection"
            subtitle={account.isManual ? "Manual" : "Plaid"}
            divider
          />
          {account.balanceUpdatedAt ? (
            <ListRow
              title="Last balance update"
              subtitle={formatRelativeTime(account.balanceUpdatedAt)}
              divider
            />
          ) : null}
        </Card>

        {!account.isManual && account.plaidItemId ? (
          <Button
            label="Refresh balance"
            variant="secondary"
            loading={refreshMut.isPending}
            onPress={() => refreshMut.mutate()}
            testID="account-refresh"
          />
        ) : null}

        {account.isManual ? (
          <>
            <Button
              label="Edit account"
              variant="secondary"
              onPress={() => router.push({ pathname: "/(app)/accounts/[id]/edit", params: { id: account.id } })}
              testID="account-edit"
            />
            <Button
              label="Delete account"
              variant="ghost"
              loading={deleteMut.isPending}
              onPress={() => Alert.alert(
                "Delete this account?",
                "Transactions tied to this account will be orphaned but kept in your history.",
                [
                  { text: "Cancel", style: "cancel" },
                  { text: "Delete", style: "destructive", onPress: () => deleteMut.mutate() },
                ],
              )}
              testID="account-delete"
            />
          </>
        ) : null}
      </ScrollView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  content:  { paddingVertical: 16, gap: 16 },
  amount:   { color: colors.text.primary, marginTop: 12, fontVariant: ["tabular-nums"] },
  skel:     { padding: 16 },
  errorWrap:{ flex: 1, justifyContent: "center" },
});
