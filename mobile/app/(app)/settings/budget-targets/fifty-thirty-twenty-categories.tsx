import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import ReanimatedSwipeable from "react-native-gesture-handler/ReanimatedSwipeable";
import { useRouter } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import type { FiftyThirtyTwentyBucketWire } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import {
  ActionSheet,
  Badge,
  Button,
  Card,
  ErrorState,
  Input,
  SkeletonRow,
  useToast,
} from "@/components/ui";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

const BUCKET_LABEL: Record<FiftyThirtyTwentyBucketWire, string> = {
  needs:   "Needs",
  wants:   "Wants",
  savings: "Savings",
};
const BUCKETS: FiftyThirtyTwentyBucketWire[] = ["needs", "wants", "savings"];

interface CategoryDraft {
  key: string;
  name: string;
  bucket: FiftyThirtyTwentyBucketWire;
}

/**
 * 50/30/20 category-assignment editor (Gap 13): tap a row's bucket pill to
 * move it (bottom-sheet picker), swipe to remove, add at the bottom. Changes
 * apply to NEW transactions only — past mappings keep their bucket.
 */
export default function FiftyThirtyTwentyCategoriesScreen() {
  const router = useRouter();
  const toast = useToast();
  const state = useQuery({
    queryKey: queryKeys.budgetMethod.targets,
    queryFn: api.budgetMethod.targets.state,
    staleTime: 30 * 1000,
  });
  const [categories, setCategories] = useState<CategoryDraft[] | null>(null);
  const [pickerForKey, setPickerForKey] = useState<string | null>(null);
  const [newName, setNewName] = useState("");

  useEffect(() => {
    if (categories === null && state.data?.fiftyThirtyTwenty) {
      setCategories(
        [...state.data.fiftyThirtyTwenty.categories]
          .sort((a, b) => a.sortOrder - b.sortOrder)
          .map((c) => ({ key: c.id, name: c.name, bucket: c.bucket })),
      );
    }
  }, [categories, state.data]);

  const save = useMutation({
    mutationFn: (rows: CategoryDraft[]) =>
      api.budgetMethod.targets.saveFiftyThirtyTwentyCategories(
        rows.map((c, i) => ({ bucket: c.bucket, name: c.name, sortOrder: i })),
      ),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.targets });
      void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.fiftyThirtyTwentySummary });
      toast.show({ message: "Categories updated", variant: "success" });
      router.back();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  if (state.isError) {
    return (
      <Screen>
        <Header title="Category Assignments" />
        <ErrorState onRetry={() => void state.refetch()} />
      </Screen>
    );
  }

  const pickerCategory = (categories ?? []).find((c) => c.key === pickerForKey) ?? null;

  return (
    <Screen>
      <Header title="Category Assignments" />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}>
        {categories === null ? (
          <Card>{[0, 1, 2, 3].map((i) => <SkeletonRow key={i} />)}</Card>
        ) : (
          <>
            <Card style={{ marginBottom: 12, backgroundColor: colors.muted }}>
              <Text className="font-sans text-xs text-foreground">
                Category changes apply to new transactions. Past transactions keep their current
                assignments.
              </Text>
            </Card>

            <View className="gap-2">
              {categories.map((c) => (
                <ReanimatedSwipeable
                  key={c.key}
                  friction={2}
                  rightThreshold={60}
                  overshootRight={false}
                  renderRightActions={() => (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Remove ${c.name}`}
                      onPress={() => {
                        void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                        setCategories((rows) => (rows ?? []).filter((r) => r.key !== c.key));
                      }}
                      className="items-center justify-center rounded-2xl px-6"
                      style={{ backgroundColor: colors.danger, minHeight: MIN_TOUCH_TARGET }}
                    >
                      <Text className="font-sans text-sm font-semibold text-white">Remove</Text>
                    </Pressable>
                  )}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Change bucket for ${c.name}`}
                    onPress={() => setPickerForKey(c.key)}
                    className="flex-row items-center justify-between rounded-2xl border border-border bg-surface px-4 active:opacity-80"
                    style={{ minHeight: MIN_TOUCH_TARGET + 6 }}
                  >
                    <Text className="flex-1 font-sans text-base text-foreground" numberOfLines={1}>
                      {c.name}
                    </Text>
                    <Badge label={BUCKET_LABEL[c.bucket]} />
                  </Pressable>
                </ReanimatedSwipeable>
              ))}
            </View>

            <View className="mt-4 flex-row items-center gap-2">
              <View className="flex-1">
                <Input
                  value={newName}
                  onChangeText={setNewName}
                  placeholder="New category name"
                  accessibilityLabel="New category name"
                />
              </View>
              <Button
                variant="secondary"
                onPress={() => {
                  const name = newName.trim();
                  if (!name) return;
                  setCategories((rows) => [
                    ...(rows ?? []),
                    { key: `new-${Date.now()}`, name, bucket: "needs" },
                  ]);
                  setNewName("");
                }}
              >
                Add
              </Button>
            </View>

            <View className="mt-4">
              <Button loading={save.isPending} onPress={() => categories && save.mutate(categories)}>
                Save
              </Button>
            </View>
          </>
        )}
      </ScrollView>

      <ActionSheet
        isOpen={pickerForKey !== null}
        onClose={() => setPickerForKey(null)}
        title={pickerCategory ? `Move "${pickerCategory.name}" to…` : "Move category to…"}
        actions={BUCKETS.map((bucket) => ({
          label: BUCKET_LABEL[bucket],
          onPress: () => {
            setCategories((rows) =>
              (rows ?? []).map((r) => (r.key === pickerForKey ? { ...r, bucket } : r)),
            );
            setPickerForKey(null);
          },
        }))}
      />
    </Screen>
  );
}
