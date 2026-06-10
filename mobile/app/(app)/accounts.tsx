import { useCallback, useState } from "react";
import { RefreshControl, Text, View } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { useLocalSearchParams } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import type { MobileDashboardResponse } from "../../../schemas/api/responses";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { usePlaidLink } from "@/hooks/usePlaidLink";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import {
  AccountCard,
  ActionSheet,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Skeleton,
  useToast,
  type AccountView,
} from "@/components/ui";
import { colors } from "@/constants/colors";

/** Plaid institution IDs that refuse third-party aggregation by policy.
 *  ins_12 = Fidelity. Surfaced as an explainer, not an error. */
const POLICY_BLOCKED_INSTITUTIONS = new Set(["ins_12"]);

function AccountsSkeleton() {
  return (
    <View className="gap-3 px-4 pt-2">
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} width="100%" height={84} borderRadius={16} />
      ))}
      <Skeleton width="100%" height={48} borderRadius={12} />
    </View>
  );
}

export default function AccountsScreen() {
  const toast = useToast();
  const { highlight } = useLocalSearchParams<{ highlight?: string }>();
  const { openPlaidLink, isOpening } = usePlaidLink();
  const [disconnectTarget, setDisconnectTarget] = useState<AccountView | null>(null);
  const [showFidelityNote, setShowFidelityNote] = useState(false);

  // The dashboard aggregate carries the server-computed health state the
  // status dots need (plain /api/accounts has no Plaid item status).
  const dashboard = useQuery({
    queryKey: queryKeys.dashboard,
    queryFn: api.mobile.dashboard,
    staleTime: 15 * 60 * 1000,
  });
  const accounts: AccountView[] = (dashboard.data?.accounts ?? []) as
    MobileDashboardResponse["accounts"];

  const invalidateAll = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.accounts }),
      queryClient.invalidateQueries({ queryKey: queryKeys.dashboard }),
      queryClient.invalidateQueries({ queryKey: queryKeys.transactions.all }),
    ]);
  }, []);

  const disconnect = useMutation({
    mutationFn: (itemId: string) => api.plaid.disconnectItem(itemId),
    onMutate: async (itemId) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.dashboard });
      const previous = queryClient.getQueryData<MobileDashboardResponse>(queryKeys.dashboard);
      queryClient.setQueryData<MobileDashboardResponse>(queryKeys.dashboard, (old) =>
        old
          ? { ...old, accounts: old.accounts.filter((a) => a.plaidItemId !== itemId) }
          : old,
      );
      return { previous };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(queryKeys.dashboard, ctx.previous);
      toast.show({ message: messageForError(err), variant: "error" });
    },
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void invalidateAll();
    },
  });

  const handlePlaidError = useCallback(
    (err: unknown) => {
      const code =
        typeof err === "object" && err !== null && "errorCode" in err
          ? String((err as { errorCode: unknown }).errorCode)
          : null;
      if (code === "INSTITUTION_NOT_SUPPORTED") {
        setShowFidelityNote(true);
        return;
      }
      toast.show({ message: messageForError(err), variant: "error" });
    },
    [toast],
  );

  const connectBank = useCallback(() => {
    void openPlaidLink({
      onSuccess: async ({ publicToken, institutionId }) => {
        if (institutionId && POLICY_BLOCKED_INSTITUTIONS.has(institutionId)) {
          setShowFidelityNote(true);
        }
        try {
          await api.plaid.exchange({ publicToken, institutionId });
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          await invalidateAll();
        } catch (err) {
          toast.show({ message: messageForError(err), variant: "error" });
        }
      },
      onError: handlePlaidError,
    });
  }, [openPlaidLink, invalidateAll, toast, handlePlaidError]);

  const reconnect = useCallback(
    (account: AccountView) => {
      if (!account.plaidItemId) return;
      void openPlaidLink({
        mode: "reauth",
        itemId: account.plaidItemId,
        onSuccess: async () => {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          await invalidateAll();
        },
        onError: handlePlaidError,
      });
    },
    [openPlaidLink, invalidateAll, handlePlaidError],
  );

  if (dashboard.isLoading) {
    return (
      <Screen>
        <Text className="px-4 py-2 font-sans text-xl font-bold text-foreground">Accounts</Text>
        <AccountsSkeleton />
      </Screen>
    );
  }
  if (dashboard.isError) {
    return (
      <Screen>
        <Text className="px-4 py-2 font-sans text-xl font-bold text-foreground">Accounts</Text>
        <ErrorState onRetry={() => void dashboard.refetch()} />
      </Screen>
    );
  }

  return (
    <Screen>
      <Text className="px-4 py-2 font-sans text-xl font-bold text-foreground">Accounts</Text>
      <FlashList
        data={accounts}
        keyExtractor={(a) => a.id}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 96 }}
        refreshControl={
          <RefreshControl
            refreshing={dashboard.isRefetching}
            onRefresh={() => void dashboard.refetch()}
            tintColor={colors.primary}
          />
        }
        ListHeaderComponent={
          showFidelityNote ? (
            <Card style={{ marginBottom: 12, backgroundColor: colors.muted }}>
              <Text className="font-sans text-sm text-foreground">
                Fidelity doesn&apos;t support third-party connections by policy — this isn&apos;t
                a bug. You can track your Fidelity accounts by entering balances manually.
              </Text>
              <View className="mt-2 self-start">
                <Button variant="ghost" size="sm" onPress={() => setShowFidelityNote(false)}>
                  Got it
                </Button>
              </View>
            </Card>
          ) : null
        }
        ListEmptyComponent={
          <EmptyState
            icon="🏦"
            title="No accounts connected"
            body="Connect your bank and Compound pulls balances and transactions automatically — read-only, always."
            action={{ label: "Connect your bank", onPress: connectBank }}
          />
        }
        renderItem={({ item }) => (
          <AccountCard
            account={item}
            highlighted={highlight === item.id}
            onReconnect={() => reconnect(item)}
            onDisconnect={item.plaidItemId ? () => setDisconnectTarget(item) : undefined}
          />
        )}
      />
      <View className="absolute bottom-3 left-4 right-4">
        <Button onPress={connectBank} loading={isOpening}>
          Connect another bank
        </Button>
      </View>

      <ActionSheet
        isOpen={disconnectTarget !== null}
        onClose={() => setDisconnectTarget(null)}
        title={
          disconnectTarget
            ? `Disconnect ${disconnectTarget.institutionName ?? disconnectTarget.name}? Past transactions stay in your history.`
            : undefined
        }
        actions={[
          {
            label: "Disconnect",
            variant: "danger",
            onPress: () => {
              if (disconnectTarget?.plaidItemId) {
                disconnect.mutate(disconnectTarget.plaidItemId);
              }
              setDisconnectTarget(null);
            },
          },
        ]}
      />
    </Screen>
  );
}
