import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { AccountForm, type AccountFormValues } from "@/components/AccountForm";
import { SkeletonCard } from "@/components/Skeleton";
import { toast } from "@/components/Toast";
import { listAccounts, updateAccount } from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import { successHaptic } from "@/util/haptics";

export default function EditAccountScreen() {
  const { id }  = useLocalSearchParams<{ id: string }>();
  const router  = useRouter();
  const qc      = useQueryClient();

  const query = useQuery({
    queryKey: qk.accounts.all,
    queryFn:  () => listAccounts().then((r) => r.accounts),
  });

  const mut = useMutation({
    mutationFn: (v: AccountFormValues) => updateAccount(id!, {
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
      toast.success("Account updated");
      qc.invalidateQueries({ queryKey: qk.accounts.all });
      router.back();
    },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't save"),
  });

  const account = (query.data ?? []).find((a) => a.id === id);

  if (!account) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Edit account" }} />
        <SkeletonCard lines={3} />
      </ScreenContainer>
    );
  }

  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: true, title: "Edit account" }} />
      <AccountForm
        submitting={mut.isPending}
        submitLabel="Save changes"
        initial={{
          name:             account.name,
          institutionName:  account.institutionName ?? "",
          mask:             account.mask ?? "",
          type:             account.type,
          subtype:          account.subtype ?? "",
          currentBalance:   (account.currentBalanceCents / 100).toFixed(2),
          availableBalance: account.availableBalanceCents != null ? (account.availableBalanceCents / 100).toFixed(2) : "",
        }}
        onSubmit={(v) => mut.mutate(v)}
      />
    </ScreenContainer>
  );
}
