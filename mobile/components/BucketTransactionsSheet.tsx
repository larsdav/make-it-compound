import { Pressable, ScrollView, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { formatCurrency, formatDate } from "@compound/shared";
import { api } from "../lib/api";
import { queryKeys } from "../constants/queryKeys";
import { BottomSheet, MerchantAvatar, SkeletonRow } from "./ui";
import { colors } from "../constants/colors";
import { MIN_TOUCH_TARGET } from "../constants/spacing";

/**
 * Budget bucket drill-down sheet (mobile mirror of web's
 * components/budget/BucketTransactionsSheet.tsx) — "tap an envelope / category
 * / bucket to see the transactions inside it". Shared across all four
 * mapping-method sections; each passes the bucketId it set on tap.
 *
 * GET /api/budget/bucket-transactions — the header's spent total reconciles
 * EXACTLY to the bucket's on-screen spend bar (server mirrors each method's
 * spend helper). Tapping a row closes the sheet and pushes the transaction
 * detail screen (where the user can recategorize / split / exclude). Web's
 * mirror has no detail route, so it deep-links the filtered list instead.
 */
export function BucketTransactionsSheet({
  bucketId,
  fallbackName,
  fallbackSpentCents,
  onClose,
}: {
  bucketId: string | null;
  fallbackName?: string;
  fallbackSpentCents?: number;
  onClose: () => void;
}) {
  const router = useRouter();
  const query = useQuery({
    queryKey: queryKeys.budget.bucketTransactions(bucketId ?? ""),
    queryFn: () => api.budget.bucketTransactions(bucketId as string),
    enabled: !!bucketId,
    staleTime: 30 * 1000,
  });

  const data = query.data;
  const name = data?.bucketName ?? fallbackName ?? "Bucket";
  const spent = data?.spentCents ?? fallbackSpentCents ?? 0;

  return (
    <BottomSheet isOpen={bucketId !== null} onClose={onClose}>
      <View className="px-4 pb-2">
        <Text className="font-sans text-base font-bold text-foreground" numberOfLines={1}>
          {name}
        </Text>
        <Text className="mt-0.5 font-sans text-sm text-muted-foreground">
          <Text className="font-bold text-foreground">{formatCurrency(spent)}</Text> spent this month
        </Text>
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 24 }}>
        {query.isError ? (
          <Text className="px-2 py-6 text-center font-sans text-sm text-muted-foreground">
            Couldn&apos;t load these transactions.
          </Text>
        ) : !data ? (
          <View className="gap-1 pt-2">
            {[0, 1, 2, 3, 4].map((i) => (
              <SkeletonRow key={i} />
            ))}
          </View>
        ) : data.transactions.length === 0 ? (
          <Text className="px-2 py-6 text-center font-sans text-sm text-muted-foreground">
            No transactions in this bucket yet this month.
          </Text>
        ) : (
          data.transactions.map((t) => {
            const isRefund = t.amountCents < 0;
            return (
              <Pressable
                key={t.id}
                accessibilityRole="button"
                accessibilityLabel={`Open ${t.merchantName ?? t.name}`}
                onPress={() => {
                  onClose();
                  router.push(`/(app)/transactions/${t.id}`);
                }}
                className="flex-row items-center gap-3 rounded-xl px-2 py-2 active:bg-muted"
                style={{ minHeight: MIN_TOUCH_TARGET }}
              >
                <MerchantAvatar logoUrl={t.logoUrl} icon="🛍️" color={null} size={36} />
                <View className="min-w-0 flex-1">
                  <Text className="font-sans text-sm text-foreground" numberOfLines={1}>
                    {t.merchantName ?? t.name}
                  </Text>
                  <Text className="font-sans text-xs text-muted-foreground">
                    {formatDate(t.date, "short")}
                    {t.mappingSource === "ai" ? "  · AI" : ""}
                    {t.pending ? "  · pending" : ""}
                  </Text>
                </View>
                <Text
                  className="font-sans text-sm font-medium"
                  style={{ color: isRefund ? colors.success : colors.foreground }}
                >
                  {isRefund ? "+" : ""}
                  {formatCurrency(Math.abs(t.amountCents))}
                </Text>
              </Pressable>
            );
          })
        )}
      </ScrollView>
    </BottomSheet>
  );
}
