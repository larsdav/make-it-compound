import { Stack, useRouter } from "expo-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { DebtForm, type DebtFormValues } from "@/components/DebtForm";
import { toast } from "@/components/Toast";
import { createDebt } from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import { successHaptic } from "@/util/haptics";

export default function NewDebtScreen() {
  const router = useRouter();
  const qc = useQueryClient();

  const mut = useMutation({
    mutationFn: (v: DebtFormValues) => {
      const balanceCents = Math.round(parseFloat(v.balance || "0") * 100);
      return createDebt({
        name:                 v.name,
        type:                 v.type,
        balanceCents,
        // No separate "starting balance" field — seed it from the current
        // balance so payoff math has an origin to measure progress against.
        originalBalanceCents: balanceCents,
        aprBasisPoints:       Math.round(parseFloat(v.apr || "0") * 100),
        minPaymentCents:      Math.round(parseFloat(v.minimumPayment || "0") * 100),
        payoffStrategy:       v.payoffStrategy,
      });
    },
    onSuccess: () => {
      successHaptic();
      toast.success("Debt added");
      qc.invalidateQueries({ queryKey: qk.debts });
      router.back();
    },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't add debt"),
  });

  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: true, title: "Add Debt" }} />
      <DebtForm submitting={mut.isPending} onSubmit={(v) => mut.mutate(v)} submitLabel="Add debt" />
    </ScreenContainer>
  );
}
