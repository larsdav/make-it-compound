import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { GoalForm, type GoalFormValues } from "@/components/GoalForm";
import { SkeletonCard } from "@/components/Skeleton";
import { toast } from "@/components/Toast";
import { getGoal, updateGoal } from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import { useAccounts } from "@/hooks/useAccounts";
import { successHaptic } from "@/util/haptics";

export default function EditGoalScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const qc     = useQueryClient();
  const accountsQuery = useAccounts();

  const query = useQuery({
    queryKey: qk.goal(id ?? ""),
    queryFn:  () => getGoal(id!),
    enabled:  !!id,
  });

  const mut = useMutation({
    mutationFn: (v: GoalFormValues) => updateGoal(id!, {
      title:           v.title,
      targetAmount:    Math.round(parseFloat(v.targetAmount || "0") * 100),
      targetDate:      v.targetDate || null,
      emoji:           v.emoji,
      color:           v.color,
      isFamilyVisible: v.isFamilyVisible,
      accountId:       v.accountId || null,
    }),
    onSuccess: () => {
      successHaptic();
      toast.success("Goal updated");
      qc.invalidateQueries({ queryKey: qk.goal(id!) });
      qc.invalidateQueries({ queryKey: qk.goals });
      router.back();
    },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't save"),
  });

  if (!query.data) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Edit goal" }} />
        <SkeletonCard lines={3} />
      </ScreenContainer>
    );
  }

  const g = query.data;
  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: true, title: "Edit goal" }} />
      <GoalForm
        submitting={mut.isPending}
        submitLabel="Save changes"
        accounts={accountsQuery.data}
        initial={{
          title:           g.title,
          targetAmount:    (g.targetAmount / 100).toFixed(2),
          targetDate:      g.targetDate ?? "",
          emoji:           g.emoji ?? "🎯",
          color:           g.color || "#085041",
          isFamilyVisible: g.isFamilyVisible,
          accountId:       g.accountId ?? "",
        }}
        onSubmit={(v) => mut.mutate(v)}
      />
    </ScreenContainer>
  );
}
