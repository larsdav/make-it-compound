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
    mutationFn: (v: DebtFormValues) => createDebt({
      name:           v.name,
      balanceCents:   Math.round(parseFloat(v.balance || "0") * 100),
      aprBp:          Math.round(parseFloat(v.apr || "0") * 100),
      minimumPayment: Math.round(parseFloat(v.minimumPayment || "0") * 100),
      lender:         v.lender || null,
      type:           v.type,
      payoffStrategy: v.payoffStrategy,
    }),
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
      <Stack.Screen options={{ headerShown: true, title: "Add debt" }} />
      <DebtForm submitting={mut.isPending} onSubmit={(v) => mut.mutate(v)} submitLabel="Add debt" />
    </ScreenContainer>
  );
}
