import { useMutation } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { trackEvent } from "@/lib/analytics";
import type { BudgetsResponse } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { useToast } from "@/components/ui";

/**
 * Shared budget-category mutations for one month — used by BOTH the budget
 * list screen (`(app)/budget/index.tsx`, inline target-edit + rollover
 * toggle) and the category detail screen (`(app)/budget/category/[id].tsx`,
 * the promoted former CategorySheet). Single implementation so cache
 * updates/optimistic writes never drift between the two screens.
 */
export function useBudgetMonthMutations(month: string) {
  const toast = useToast();
  const monthParam = `${month}-01`;
  const budgetKey = queryKeys.budget.month(month);

  const saveTarget = useMutation({
    mutationFn: ({ categoryId, cents }: { categoryId: string; cents: number }) =>
      api.budget.put({ items: [{ categoryId, month: monthParam, amountCents: cents }] }),
    onMutate: async ({ categoryId, cents }) => {
      await queryClient.cancelQueries({ queryKey: budgetKey });
      const previous = queryClient.getQueryData<BudgetsResponse>(budgetKey);
      queryClient.setQueryData<BudgetsResponse>(budgetKey, (old) => {
        if (!old) return old;
        const exists = old.budgets.some((b) => b.categoryId === categoryId);
        return {
          ...old,
          budgets: exists
            ? old.budgets.map((b) =>
                b.categoryId === categoryId ? { ...b, amountCents: cents } : b,
              )
            : [
                ...old.budgets,
                {
                  // Placeholder id until the refetch lands the real row —
                  // the rollover toggle is hidden for rows without a
                  // server id, so this is never PATCHed.
                  id: `pending-${categoryId}`,
                  categoryId,
                  month: monthParam,
                  amountCents: cents,
                  rollover: false,
                  rolloverCents: 0,
                  spentCents: 0,
                  previousMonthSpentCents: 0,
                },
              ],
        };
      });
      return { previous };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(budgetKey, ctx.previous);
      toast.show({ message: messageForError(err), variant: "error" });
    },
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      trackEvent("budget_category_edited");
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: budgetKey }),
  });

  const setRollover = useMutation({
    mutationFn: ({ budgetId, rollover }: { budgetId: string; rollover: boolean }) =>
      api.budget.setRollover(budgetId, rollover),
    onMutate: async ({ budgetId, rollover }) => {
      await queryClient.cancelQueries({ queryKey: budgetKey });
      const previous = queryClient.getQueryData<BudgetsResponse>(budgetKey);
      queryClient.setQueryData<BudgetsResponse>(budgetKey, (old) =>
        old
          ? { ...old, budgets: old.budgets.map((b) => (b.id === budgetId ? { ...b, rollover } : b)) }
          : old,
      );
      return { previous };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(budgetKey, ctx.previous);
      toast.show({ message: messageForError(err), variant: "error" });
    },
    onSuccess: (_data, { rollover }) => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      toast.show({ message: rollover ? "Rollover enabled." : "Rollover disabled.", variant: "success" });
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: budgetKey }),
  });

  const cover = useMutation({
    mutationFn: (vars: { fromCategoryId: string; toCategoryId: string; amountCents: number }) =>
      api.budget.cover({ month: monthParam, ...vars }),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void queryClient.invalidateQueries({ queryKey: budgetKey });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const archiveCategory = useMutation({
    mutationFn: (id: string) => api.categories.update(id, { archived: true }),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void queryClient.invalidateQueries({ queryKey: queryKeys.categories });
      void queryClient.invalidateQueries({ queryKey: queryKeys.budget.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  return { monthParam, budgetKey, saveTarget, setRollover, cover, archiveCategory };
}
