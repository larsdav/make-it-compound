import { Stack, useRouter } from "expo-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { GoalForm, type GoalFormValues } from "@/components/GoalForm";
import { toast } from "@/components/Toast";
import { createGoal } from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import { successHaptic } from "@/util/haptics";

export default function NewGoalScreen() {
  const router = useRouter();
  const qc = useQueryClient();

  const mut = useMutation({
    mutationFn: (v: GoalFormValues) => createGoal({
      name:              v.name,
      targetAmountCents: Math.round(parseFloat(v.targetAmount || "0") * 100),
      targetDate:        v.targetDate || null,
      emoji:             v.emoji,
      color:             v.color,
      isFamilyVisible:   v.isFamilyVisible,
    }),
    onSuccess: () => {
      successHaptic();
      toast.success("Goal created");
      qc.invalidateQueries({ queryKey: qk.goals });
      router.back();
    },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't create goal"),
  });

  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: true, title: "New goal" }} />
      <GoalForm submitting={mut.isPending} onSubmit={(v) => mut.mutate(v)} submitLabel="Create goal" />
    </ScreenContainer>
  );
}
