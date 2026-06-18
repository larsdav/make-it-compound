import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import type { MerchantAutomapEntryResponse } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { Button, EmptyState, ErrorState, Input, useToast } from "@/components/ui";
import { TransactionRowSkeleton } from "@/components/skeletons";
import { useBudgetMethod } from "@/hooks/useBudgetMethod";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

function AutomapRow({
  entry,
  actionLabel,
  onToggle,
}: {
  entry: MerchantAutomapEntryResponse;
  actionLabel: string;
  onToggle: () => void;
}) {
  return (
    <View
      className="flex-row items-center justify-between border-b border-border px-4 py-2.5"
      style={{ backgroundColor: colors.surface }}
    >
      <Text className="flex-1 font-sans text-sm text-foreground">
        {entry.merchantLabel}
        {entry.isDefault ? (
          <Text className="font-sans text-xs text-muted-foreground"> · default</Text>
        ) : null}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${actionLabel} ${entry.merchantLabel}`}
        onPress={onToggle}
        className="items-center justify-center active:opacity-70"
        style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET, paddingHorizontal: 4 }}
      >
        <Text className="font-sans text-sm font-semibold" style={{ color: colors.primary }}>
          {actionLabel}
        </Text>
      </Pressable>
    </View>
  );
}

/**
 * "Never auto-categorize" — its own settings screen (web parity:
 * /app/settings/auto-categorize). Manages the everything-store merchants
 * (Amazon, …) excluded from auto-mapping. Mapping-based methods only.
 */
export default function AutoCategorizeScreen() {
  const toast = useToast();
  const bm = useBudgetMethod();
  const [newAbstainMerchant, setNewAbstainMerchant] = useState("");

  const isMappingMethod =
    bm.method === "envelope" ||
    bm.method === "zero_based" ||
    bm.method === "fifty_thirty_twenty" ||
    bm.method === "custom";

  const automapQuery = useQuery({
    queryKey: queryKeys.merchantAutomap,
    queryFn: api.merchantAutomap.list,
    staleTime: 5 * 60 * 1000,
    enabled: isMappingMethod,
  });

  const setAutomap = useMutation({
    mutationFn: ({ merchant, abstain }: { merchant: string; abstain: boolean }) =>
      api.merchantAutomap.set(merchant, abstain),
    onSuccess: (data) => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      queryClient.setQueryData(queryKeys.merchantAutomap, data);
      setNewAbstainMerchant("");
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const automapEntries = automapQuery.data?.merchants ?? [];
  const abstained = automapEntries.filter((e) => e.abstain);
  const autoMapped = automapEntries.filter((e) => !e.abstain);

  return (
    <Screen>
      <Header title="Never Auto-Categorize" />
      {!isMappingMethod ? (
        <EmptyState
          icon="🛒"
          title="Nothing to exclude"
          body="Your current budget method doesn't auto-categorize transactions into budget buckets, so there's nothing to exclude here."
        />
      ) : automapQuery.isLoading ? (
        <View>
          {[0, 1, 2, 3].map((i) => (
            <TransactionRowSkeleton key={i} delay={i * 80} />
          ))}
        </View>
      ) : automapQuery.isError ? (
        <ErrorState onRetry={() => void automapQuery.refetch()} />
      ) : (
        <ScrollView contentContainerStyle={{ paddingBottom: 96 }}>
          <Text className="mb-1 mt-2 px-4 font-sans text-xs text-muted-foreground">
            Stores like Amazon sell across too many categories for any single budget envelope to
            be right, so they&apos;re left for you to assign on each transaction.
          </Text>

          <View className="flex-row items-center gap-2 px-4 pt-2">
            <View className="flex-1">
              <Input
                value={newAbstainMerchant}
                onChangeText={setNewAbstainMerchant}
                placeholder="Add a merchant (e.g. Amazon)"
                maxLength={200}
                autoCorrect={false}
              />
            </View>
            <Button
              size="sm"
              onPress={() => setAutomap.mutate({ merchant: newAbstainMerchant.trim(), abstain: true })}
              loading={setAutomap.isPending}
              disabled={newAbstainMerchant.trim().length === 0}
            >
              Add
            </Button>
          </View>

          {abstained.length > 0 ? (
            <Text className="mb-1 mt-4 px-4 font-sans text-xs font-semibold uppercase text-muted-foreground">
              Always manual
            </Text>
          ) : null}
          {abstained.map((e) => (
            <AutomapRow
              key={e.merchantNormalized}
              entry={e}
              actionLabel="Auto-categorize"
              onToggle={() => setAutomap.mutate({ merchant: e.merchantLabel, abstain: false })}
            />
          ))}

          {autoMapped.length > 0 ? (
            <>
              <Text className="mb-1 mt-4 px-4 font-sans text-xs font-semibold uppercase text-muted-foreground">
                Auto-categorized
              </Text>
              {autoMapped.map((e) => (
                <AutomapRow
                  key={e.merchantNormalized}
                  entry={e}
                  actionLabel="Never"
                  onToggle={() => setAutomap.mutate({ merchant: e.merchantLabel, abstain: true })}
                />
              ))}
            </>
          ) : null}
        </ScrollView>
      )}
    </Screen>
  );
}
