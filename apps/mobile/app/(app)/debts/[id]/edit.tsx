import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { DebtForm, type DebtFormValues } from "@/components/DebtForm";
import { SkeletonCard } from "@/components/Skeleton";
import { toast } from "@/components/Toast";
import { listDebts, updateDebt } from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import { successHaptic } from "@/util/haptics";

export default function EditDebtScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const qc     = useQueryClient();

  const query = useQuery({
    queryKey: qk.debts,
    queryFn:  () => listDebts().then((r) => r.debts),
  });

  const mut = useMutation({
    mutationFn: (v: DebtFormValues) => updateDebt(id!, {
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
      toast.success("Debt updated");
      qc.invalidateQueries({ queryKey: qk.debts });
      router.back();
    },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't save"),
  });

  const debt = (query.data ?? []).find((d) => d.id === id);
  if (!debt) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Edit debt" }} />
        <SkeletonCard lines={3} />
      </ScreenContainer>
    );
  }

  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: true, title: "Edit debt" }} />
      <DebtForm
        submitting={mut.isPending}
        submitLabel="Save changes"
        initial={{
          name:           debt.name,
          balance:        (debt.balanceCents / 100).toFixed(2),
          apr:            (debt.aprBp / 100).toFixed(2),
          minimumPayment: (debt.minimumPayment / 100).toFixed(2),
          lender:         debt.lender ?? "",
          type:           debt.type,
          payoffStrategy: debt.payoffStrategy,
        }}
        onSubmit={(v) => mut.mutate(v)}
      />
    </ScreenContainer>
  );
}
