import { useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { useRouter } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { currentMonthKey, type Category } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { useOnboardingStore } from "@/stores/onboarding";
import { trackEvent } from "@/lib/analytics";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Button, CurrencyInput, ErrorState, SkeletonRow, useToast } from "@/components/ui";

/** Fallback set when the account has no usable categories yet, with the
 *  same suggested targets used for pre-population. */
const DEFAULT_CATEGORIES: Array<{ name: string; icon: string; suggestedCents: number }> = [
  { name: "Housing", icon: "🏠", suggestedCents: 1500_00 },
  { name: "Food", icon: "🍽️", suggestedCents: 600_00 },
  { name: "Transport", icon: "🚗", suggestedCents: 300_00 },
  { name: "Entertainment", icon: "🎬", suggestedCents: 150_00 },
  { name: "Savings", icon: "💰", suggestedCents: 400_00 },
];

/** Suggested target by category name keyword — editable pre-population only. */
function suggestCents(name: string): number {
  const n = name.toLowerCase();
  if (/(rent|housing|mortgage|home)/.test(n)) return 1500_00;
  if (/(grocer|food|dining|restaurant)/.test(n)) return 600_00;
  if (/(transport|gas|auto|car|fuel)/.test(n)) return 300_00;
  if (/(saving|invest)/.test(n)) return 400_00;
  if (/(entertain|fun|subscri)/.test(n)) return 150_00;
  return 200_00;
}

interface BudgetDraftRow {
  /** Existing category id, or null when it must be created on save. */
  categoryId: string | null;
  name: string;
  icon: string;
  cents: number | null;
}

export default function BuildBudgetScreen() {
  const router = useRouter();
  const toast = useToast();
  const setStep = useOnboardingStore((s) => s.setStep);
  const setBudgetCategoryCount = useOnboardingStore((s) => s.setBudgetCategoryCount);
  const [rows, setRows] = useState<BudgetDraftRow[] | null>(null);

  // Default categories are seeded server-side on first login, so this also
  // covers the Plaid-connected case — top spending categories land in the
  // same list once the initial sync categorizes them.
  const categoriesQuery = useQuery({
    queryKey: queryKeys.categories,
    queryFn: api.categories.list,
    staleTime: 60 * 1000,
  });

  const candidates = useMemo(() => {
    const cats = (categoriesQuery.data?.categories ?? []).filter(
      (c: Category) => !c.isIncome && !c.archivedAt && c.kind === "expense",
    );
    return cats.slice(0, 5);
  }, [categoriesQuery.data]);

  useEffect(() => {
    if (rows !== null || categoriesQuery.isLoading) return;
    if (candidates.length > 0) {
      setRows(
        candidates.map((c) => ({
          categoryId: c.id,
          name: c.name,
          icon: c.icon ?? "📊",
          cents: suggestCents(c.name),
        })),
      );
    } else if (categoriesQuery.isSuccess) {
      setRows(
        DEFAULT_CATEGORIES.map((c) => ({
          categoryId: null,
          name: c.name,
          icon: c.icon,
          cents: c.suggestedCents,
        })),
      );
    }
  }, [rows, candidates, categoriesQuery.isLoading, categoriesQuery.isSuccess]);

  const save = useMutation({
    mutationFn: async (draft: BudgetDraftRow[]) => {
      const month = `${currentMonthKey()}-01`;
      const items: Array<{ categoryId: string; month: string; amountCents: number }> = [];
      for (const row of draft) {
        if (row.cents === null || row.cents <= 0) continue;
        let categoryId = row.categoryId;
        if (!categoryId) {
          categoryId = (await api.categories.create({ name: row.name, icon: row.icon })).id;
        }
        items.push({ categoryId, month, amountCents: row.cents });
      }
      if (items.length > 0) await api.budget.put({ items });
      return items.length;
    },
    onSuccess: (count) => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setBudgetCategoryCount(count);
      trackEvent("onboarding_step_completed", { step: "build-budget" });
      void queryClient.invalidateQueries({ queryKey: queryKeys.budget.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.categories });
      setStep("complete");
      router.push("/onboarding/complete");
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  if (categoriesQuery.isError) {
    return (
      <Screen>
        <ErrorState onRetry={() => void categoriesQuery.refetch()} />
      </Screen>
    );
  }

  return (
    <Screen keyboardAware>
      <View className="flex-1 px-6 pt-8">
        <Text className="font-sans text-3xl font-bold text-foreground">
          Set your monthly targets
        </Text>
        <Text className="mt-2 font-sans text-base text-muted-foreground">
          Rough numbers are fine — you can fine-tune anytime from the Budget tab.
        </Text>
        <View className="mt-6 flex-1">
          {rows === null ? (
            <>
              {[0, 1, 2, 3, 4].map((i) => (
                <SkeletonRow key={i} />
              ))}
            </>
          ) : (
            <FlashList
              data={rows}
              keyExtractor={(r) => r.name}
              keyboardShouldPersistTaps="handled"
              renderItem={({ item, index }) => (
                <View className="mb-3 flex-row items-center gap-3">
                  <Text className="text-2xl">{item.icon}</Text>
                  <Text className="w-32 font-sans text-base font-medium text-foreground" numberOfLines={1}>
                    {item.name}
                  </Text>
                  <View className="flex-1">
                    <CurrencyInput
                      valueCents={item.cents}
                      onChangeCents={(cents) =>
                        setRows((prev) =>
                          prev ? prev.map((r, i) => (i === index ? { ...r, cents } : r)) : prev,
                        )
                      }
                      accessibilityLabel={`${item.name} monthly target`}
                    />
                  </View>
                </View>
              )}
            />
          )}
        </View>
        <View className="pb-6">
          <Button
            size="lg"
            loading={save.isPending}
            disabled={rows === null}
            onPress={() => rows && save.mutate(rows)}
          >
            This looks right →
          </Button>
        </View>
      </View>
    </Screen>
  );
}
