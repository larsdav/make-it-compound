import { Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatCurrency, type SuggestedTransferPair } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { Button, useToast } from "@/components/ui";
import { colors } from "@/constants/colors";

/**
 * "Possible Transfers" review card — the mobile mirror of the web
 * SuggestedTransfersCard on /app/transactions. Plaid sync + the heuristic
 * pairing pass insert transfer_pairs rows as status='suggested'; confirming
 * stamps both legs with the Account-transfer category so they stay out of
 * spending totals; rejecting sticks across syncs.
 *
 * Renders NOTHING while loading / on error / when there are no suggestions —
 * exactly like the web card, whose server component returns null when the
 * pairing engine has nothing to ask about (an auxiliary banner must never
 * block or skeleton the transactions list it sits above).
 */
export function SuggestedTransfersCard() {
  const toast = useToast();

  const pairsQuery = useQuery({
    queryKey: queryKeys.transactions.transferPairs,
    queryFn: api.transactions.transferPairs,
    staleTime: 2 * 60 * 1000,
  });

  const resolve = useMutation({
    mutationFn: ({ pairId, action }: { pairId: string; action: "confirm" | "reject" }) =>
      api.transactions.resolveTransferPair(pairId, action),
    onSuccess: (_data, vars) => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      toast.show({
        message:
          vars.action === "confirm"
            ? "Marked as a transfer — it won't count as spending."
            : "Got it — not a transfer.",
        variant: "success",
      });
      // Confirm recategorizes both legs; either action shrinks the inbox.
      void queryClient.invalidateQueries({ queryKey: queryKeys.transactions.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.budget.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
    },
    onError: (err) => {
      toast.show({ message: messageForError(err), variant: "error" });
      // pair_not_found = the list is stale (handled elsewhere) — refetch it.
      void queryClient.invalidateQueries({ queryKey: queryKeys.transactions.transferPairs });
    },
  });

  const pairs = pairsQuery.data?.pairs ?? [];
  if (pairs.length === 0) return null;

  // Match the web card's density — 5 at a time; resolving one reveals the next.
  const visible = pairs.slice(0, 5);

  return (
    <View
      accessibilityLabel="Possible transfers awaiting review"
      className="mx-4 mt-3 mb-1 rounded-2xl px-4 py-3"
      style={{
        backgroundColor: colors.warningSurface,
        borderWidth: 1,
        borderColor: colors.warning,
      }}
    >
      <Text className="font-sans text-sm font-semibold text-foreground">Possible Transfers</Text>
      <Text className="mt-0.5 font-sans text-xs text-muted-foreground">
        {pairs.length === 1
          ? "This pair looks like an account-to-account move."
          : `These ${pairs.length} pairs look like account-to-account moves.`}{" "}
        Confirm to keep them out of your spending totals.
      </Text>
      {visible.map((pair) => (
        <PairRow
          key={pair.id}
          pair={pair}
          busy={resolve.isPending && resolve.variables?.pairId === pair.id}
          disabled={resolve.isPending}
          onConfirm={() => resolve.mutate({ pairId: pair.id, action: "confirm" })}
          onReject={() => resolve.mutate({ pairId: pair.id, action: "reject" })}
        />
      ))}
    </View>
  );
}

function PairRow({
  pair,
  busy,
  disabled,
  onConfirm,
  onReject,
}: {
  pair: SuggestedTransferPair;
  busy: boolean;
  disabled: boolean;
  onConfirm: () => void;
  onReject: () => void;
}) {
  return (
    <View
      className="mt-2 rounded-xl px-3 py-2"
      style={{ backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}
    >
      <Text className="font-sans text-sm font-semibold text-foreground">
        {formatCurrency(pair.amountCents)}
      </Text>
      <Text className="mt-0.5 font-sans text-xs text-muted-foreground" numberOfLines={2}>
        {pair.outflow ? `${pair.outflow.name} (${pair.outflow.date})` : "—"}
        {"  →  "}
        {pair.inflow ? `${pair.inflow.name} (${pair.inflow.date})` : "—"}
      </Text>
      <View className="mt-2 flex-row gap-2">
        <View className="flex-1">
          <Button
            size="sm"
            loading={busy}
            disabled={disabled}
            onPress={onConfirm}
            accessibilityLabel={`Confirm ${formatCurrency(pair.amountCents)} as a transfer`}
          >
            Confirm transfer
          </Button>
        </View>
        <View className="flex-1">
          <Button
            size="sm"
            variant="secondary"
            disabled={disabled}
            onPress={onReject}
            accessibilityLabel={`Mark ${formatCurrency(pair.amountCents)} as not a transfer`}
          >
            Not a transfer
          </Button>
        </View>
      </View>
    </View>
  );
}
