/**
 * Debt detail. Shows balance, APR, min payment, lender, type. Lets the
 * user edit the balance inline (most-common action — record a payment),
 * navigate to a full edit screen, or delete.
 */

import { useState } from "react";
import { Alert, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { Button } from "@/components/Button";
import { ErrorView } from "@/components/ErrorView";
import { Sheet } from "@/components/Sheet";
import { SkeletonCard } from "@/components/Skeleton";
import { toast } from "@/components/Toast";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { listDebts, updateDebt, deleteDebt } from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import { formatCurrency } from "@/util/format";
import { successHaptic } from "@/util/haptics";

export default function DebtDetailScreen() {
  const { id }  = useLocalSearchParams<{ id: string }>();
  const router  = useRouter();
  const qc      = useQueryClient();

  const query = useQuery({
    queryKey: qk.debts,
    queryFn:  () => listDebts().then((r) => r.debts),
  });
  const debt = (query.data ?? []).find((d) => d.id === id);

  const [paymentOpen, setPaymentOpen] = useState(false);
  const [payment,     setPayment]     = useState("");

  const recordPayment = useMutation({
    mutationFn: () => {
      const cents = Math.round(parseFloat(payment || "0") * 100);
      const next  = Math.max(0, (debt?.balanceCents ?? 0) - cents);
      return updateDebt(id!, { balanceCents: next });
    },
    onSuccess: () => {
      successHaptic();
      toast.success("Payment recorded");
      qc.invalidateQueries({ queryKey: qk.debts });
      setPaymentOpen(false);
      setPayment("");
    },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't record"),
  });

  const deleteMut = useMutation({
    mutationFn: () => deleteDebt(id!),
    onSuccess: () => {
      toast.success("Debt removed");
      qc.invalidateQueries({ queryKey: qk.debts });
      router.back();
    },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't delete"),
  });

  if (!debt) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Debt" }} />
        {query.isError ? (
          <ErrorView message={query.error?.message ?? "Couldn't load"} onRetry={() => query.refetch()} />
        ) : (
          <View style={{ padding: 16 }}><SkeletonCard lines={3} /></View>
        )}
      </ScreenContainer>
    );
  }

  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: true, title: debt.name }} />
      <ScrollView contentContainerStyle={styles.content}>
        <View>
          <Text style={[typography.h1, { color: colors.brand.green, textAlign: "center" }]}>{debt.name}</Text>
          <Text style={[typography.display, { color: colors.state.error, textAlign: "center", marginTop: 8, fontVariant: ["tabular-nums"] }]}>
            {formatCurrency(debt.balanceCents)}
          </Text>
          <Text style={[typography.caption, { color: colors.text.muted, textAlign: "center", marginTop: 4 }]}>
            {(debt.aprBp / 100).toFixed(2)}% APR
          </Text>
        </View>

        <Card>
          <Row label="Lender"  value={debt.lender ?? "—"} />
          <Row label="Type"    value={debt.type.replace(/_/g, " ")} divider />
          <Row label="Minimum payment" value={formatCurrency(debt.minimumPayment)} divider />
          <Row label="Payoff strategy" value={debt.payoffStrategy} divider />
        </Card>

        <Button label="Record a payment" onPress={() => setPaymentOpen(true)} testID="debt-pay" />
        <Button label="Edit debt" variant="secondary"
          onPress={() => router.push({ pathname: "/(app)/debts/[id]/edit", params: { id: debt.id } })}
          testID="debt-edit"
        />
        <Button
          label="Delete debt" variant="ghost"
          loading={deleteMut.isPending}
          onPress={() => Alert.alert("Delete this debt?", "Payment history is removed.", [
            { text: "Cancel", style: "cancel" },
            { text: "Delete", style: "destructive", onPress: () => deleteMut.mutate() },
          ])}
        />
      </ScrollView>

      <Sheet visible={paymentOpen} onClose={() => setPaymentOpen(false)}>
        <Text style={[typography.h2, { color: colors.brand.green, marginBottom: 16 }]}>Record a payment</Text>
        <Text style={[typography.caption, { color: colors.text.muted, marginBottom: 6 }]}>Amount</Text>
        <TextInput
          testID="debt-pay-amount"
          style={styles.input}
          keyboardType="decimal-pad"
          value={payment}
          onChangeText={(s) => setPayment(s.replace(/[^\d.]/g, ""))}
          placeholder="100.00"
          placeholderTextColor={colors.text.muted}
        />
        <View style={{ height: 16 }} />
        <Button
          label="Apply"
          loading={recordPayment.isPending}
          disabled={!/^\d+(\.\d{1,2})?$/.test(payment) || parseFloat(payment) <= 0}
          onPress={() => recordPayment.mutate()}
          testID="debt-pay-apply"
        />
      </Sheet>
    </ScreenContainer>
  );
}

function Row({ label, value, divider }: { label: string; value: string; divider?: boolean }) {
  return (
    <View style={[styles.row, divider && styles.rowDivider]}>
      <Text style={[typography.body, { color: colors.text.secondary }]}>{label}</Text>
      <Text style={[typography.bodyEmphasised, { color: colors.text.primary, textTransform: "capitalize" }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  content:    { padding: 16, gap: 16 },
  row:        { padding: 14, flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  rowDivider: { borderTopWidth: 1, borderTopColor: colors.surface.divider },
  input: {
    height: 48, paddingHorizontal: 14, borderRadius: 10,
    backgroundColor: colors.surface.background, color: colors.text.primary,
    fontSize: 16,
  },
});
