import { useState } from "react";
import { Pressable, RefreshControl, Text, View } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import type { Debt } from "@compound/shared";
import { formatCurrency } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { DebtFormSheet } from "@/components/DebtFormSheet";
import {
  Badge,
  BudgetProgressBar,
  Button,
  Card,
  EmptyState,
  ErrorState,
} from "@/components/ui";
import { CardListSkeleton } from "@/components/skeletons";
import { colors } from "@/constants/colors";

/** debts.type is free-form server-side; map the known values, title-case the rest. */
function debtTypeLabel(type: string): string {
  const known: Record<string, string> = {
    credit_card: "Credit card",
    student_loan: "Student loan",
    auto_loan: "Auto loan",
    personal_loan: "Personal loan",
    mortgage: "Mortgage",
    medical: "Medical",
    other: "Other",
  };
  return known[type] ?? type.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

function DebtRow({ debt, onPress }: { debt: Debt; onPress: () => void }) {
  const paidOff = debt.balanceCents <= 0;
  const paidCents = Math.max(debt.originalBalanceCents - debt.balanceCents, 0);
  const apr = debt.aprBasisPoints / 100;
  return (
    <Pressable accessibilityRole="button" onPress={onPress} className="active:opacity-70">
      <Card style={{ marginBottom: 12 }}>
        <View className="flex-row items-center justify-between">
          <View className="flex-1 pr-2">
            <Text className="font-sans text-base font-semibold text-foreground" numberOfLines={1}>
              {debt.name}
            </Text>
            <Text className="font-sans text-xs text-muted-foreground">
              {debtTypeLabel(debt.type)}
              {apr > 0 ? ` · ${apr.toFixed(2)}% APR` : ""}
            </Text>
          </View>
          {/* Freedom-classification chip mirrors the web list: an explicit
              override shows "Crush it" (forced into the countdown) or
              "Good debt" (carried on purpose); paid-off wins the slot. */}
          {paidOff ? (
            <Badge label="Paid Off 🎉" variant="success" />
          ) : debt.treatment === "payoff" ? (
            <Badge label="Crush it" variant="danger" />
          ) : debt.treatment === "strategic" ? (
            <Badge label="Good debt" variant="success" />
          ) : null}
        </View>
        <View className="mt-3">
          <BudgetProgressBar spentCents={paidCents} budgetedCents={debt.originalBalanceCents} />
        </View>
        <View className="mt-2 flex-row items-center justify-between">
          <Text className="font-sans text-sm text-foreground">
            {formatCurrency(debt.balanceCents, { compact: true })}
            <Text className="text-muted-foreground"> remaining</Text>
          </Text>
          {debt.minPaymentCents > 0 ? (
            <Text className="font-sans text-xs text-muted-foreground">
              Min {formatCurrency(debt.minPaymentCents, { compact: true })}/mo
            </Text>
          ) : null}
        </View>
      </Card>
    </Pressable>
  );
}

export default function DebtsScreen() {
  const router = useRouter();
  const [createOpen, setCreateOpen] = useState(false);
  const debts = useQuery({
    queryKey: queryKeys.debts.all,
    queryFn: api.debts.list,
    staleTime: 5 * 60 * 1000,
  });

  if (debts.isLoading) {
    return (
      <Screen>
        <Header title="Debts" />
        <CardListSkeleton label="Loading debts" progress />
      </Screen>
    );
  }
  if (debts.isError) {
    return (
      <Screen>
        <Header title="Debts" />
        <ErrorState onRetry={() => void debts.refetch()} />
      </Screen>
    );
  }

  const rows = debts.data?.debts ?? [];
  const totalCents = rows.reduce((s, d) => s + Math.max(d.balanceCents, 0), 0);

  return (
    <Screen>
      <Header title="Debts" />
      <FlashList
        data={rows}
        keyExtractor={(d) => d.id}
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32 }}
        refreshControl={
          <RefreshControl
            refreshing={debts.isRefetching}
            onRefresh={() => void debts.refetch()}
            tintColor={colors.primary}
          />
        }
        ListHeaderComponent={
          rows.length > 0 ? (
            <Card style={{ marginBottom: 12 }}>
              <Text className="font-sans text-xs text-muted-foreground">Total debt</Text>
              <Text className="font-sans text-2xl font-bold text-foreground">
                {formatCurrency(totalCents)}
              </Text>
              <Text className="mt-1 font-sans text-xs text-muted-foreground">
                Strategy: {rows[0]?.payoffStrategy === "snowball" ? "Snowball (smallest balance first)" : "Avalanche (highest APR first)"}
              </Text>
            </Card>
          ) : null
        }
        ListEmptyComponent={
          <EmptyState
            icon="💳"
            title="No debts tracked"
            body="Track a balance and Compound shows the payoff path — and celebrates every payment."
            action={{ label: "Add a Debt", onPress: () => setCreateOpen(true) }}
          />
        }
        renderItem={({ item }) => (
          <DebtRow debt={item} onPress={() => router.push(`/(app)/debts/${item.id}`)} />
        )}
      />
      {rows.length > 0 ? (
        <View className="absolute bottom-3 left-4 right-4">
          <Button onPress={() => setCreateOpen(true)}>Add a debt</Button>
        </View>
      ) : null}
      <DebtFormSheet isOpen={createOpen} onClose={() => setCreateOpen(false)} />
    </Screen>
  );
}
