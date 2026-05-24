import { Stack, useRouter } from "expo-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { AccountForm, type AccountFormValues } from "@/components/AccountForm";
import { toast } from "@/components/Toast";
import { createAccount } from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import { successHaptic } from "@/util/haptics";

export default function NewAccountScreen() {
  const router = useRouter();
  const qc     = useQueryClient();

  const mut = useMutation({
    mutationFn: (v: AccountFormValues) => createAccount({
      name:             v.name,
      institutionName:  v.institutionName || undefined,
      mask:             v.mask || undefined,
      type:             v.type,
      subtype:          v.subtype,
      currentBalance:   v.currentBalance,
      availableBalance: v.availableBalance || undefined,
    }),
    onSuccess: () => {
      successHaptic();
      toast.success("Account added");
      qc.invalidateQueries({ queryKey: qk.accounts.all });
      router.back();
    },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't add account"),
  });

  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: true, title: "Add account" }} />
      <AccountForm
        submitting={mut.isPending}
        onSubmit={(v) => mut.mutate(v)}
        submitLabel="Add account"
      />
    </ScreenContainer>
  );
}
