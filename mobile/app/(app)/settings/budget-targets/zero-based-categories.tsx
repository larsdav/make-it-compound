import { useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import ReanimatedSwipeable from "react-native-gesture-handler/ReanimatedSwipeable";
import { useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatCurrency } from "@compound/shared";
import { api, ApiError } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import {
  ActionSheet,
  Button,
  Card,
  CurrencyInput,
  ErrorState,
  Input,
  SkeletonRow,
  useToast,
} from "@/components/ui";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";
import { BucketLinkSheet } from "@/components/BucketLinkSheet";

interface PendingDelete {
  categoryId: string;
  categoryName: string;
  mappedCount: number;
  stage: "choice" | "pick-target";
}

function invalidateZeroBased() {
  void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.zeroBasedSummary });
  void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.targets });
  void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
}

/**
 * Zero-based category editor (Gap 13): tap a row to edit name/amount inline
 * (auto-saves when committed), swipe to delete — a category with
 * current-month transactions asks whether to move them to another category
 * or leave them uncategorized (the dashboard then surfaces them for review).
 * The income-vs-assigned running total is pinned at the bottom; an
 * unbalanced budget saves fine (advisory only).
 */
export default function ZeroBasedCategoriesScreen() {
  const toast = useToast();
  // skipMapping — this screen re-reads after every save; no AI pass needed.
  const summary = useQuery({
    queryKey: queryKeys.budgetMethod.zeroBasedSummary,
    queryFn: () => api.budgetMethod.zeroBased.summary(true),
    staleTime: 15 * 1000,
  });

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editBudgetCents, setEditBudgetCents] = useState<number | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newGroup, setNewGroup] = useState("");
  const [newBudgetCents, setNewBudgetCents] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [linkSheetFor, setLinkSheetFor] = useState<string | null>(null);

  const categories = useMemo(() => summary.data?.categories ?? [], [summary.data]);
  const linkSheetCategory = categories.find((c) => c.id === linkSheetFor) ?? null;
  const groups = useMemo(() => {
    const order: string[] = [];
    for (const c of categories) if (!order.includes(c.group)) order.push(c.group);
    return order;
  }, [categories]);

  const totalBudgetedCents = categories.reduce((sum, c) => sum + c.budgetCents, 0);
  const incomeCents = summary.data?.monthlyIncomeCents ?? null;
  const differenceCents = incomeCents !== null ? incomeCents - totalBudgetedCents : null;

  function startEdit(c: { id: string; name: string; budgetCents: number }) {
    setEditingId(c.id);
    setEditName(c.name);
    setEditBudgetCents(c.budgetCents);
  }

  async function commitEdit() {
    if (!editingId) return;
    const current = categories.find((c) => c.id === editingId);
    setEditingId(null);
    if (!current) return;
    const name = editName.trim();
    const patch: { name?: string; monthlyBudgetCents?: number } = {};
    if (name && name !== current.name) patch.name = name;
    if (editBudgetCents !== null && editBudgetCents !== current.budgetCents) {
      patch.monthlyBudgetCents = editBudgetCents;
    }
    if (Object.keys(patch).length === 0) return;
    try {
      await api.budgetMethod.targets.updateZeroBasedCategory(editingId, patch);
      invalidateZeroBased();
    } catch (err) {
      toast.show({ message: messageForError(err), variant: "error" });
    }
  }

  async function addCategory() {
    const name = newName.trim();
    const group = newGroup.trim();
    if (!name || !group) {
      toast.show({ message: "New categories need a name and a group", variant: "error" });
      return;
    }
    setBusy(true);
    try {
      await api.budgetMethod.targets.addZeroBasedCategory({
        name,
        categoryGroup:      group,
        monthlyBudgetCents: newBudgetCents ?? 0,
        sortOrder:          categories.length,
      });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setAdding(false);
      setNewName("");
      setNewGroup("");
      setNewBudgetCents(null);
      invalidateZeroBased();
    } catch (err) {
      toast.show({ message: messageForError(err), variant: "error" });
    } finally {
      setBusy(false);
    }
  }

  async function requestDelete(c: { id: string; name: string }) {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setBusy(true);
    try {
      await api.budgetMethod.targets.deleteZeroBasedCategory(c.id);
      toast.show({ message: `Deleted ${c.name}`, variant: "success" });
      invalidateZeroBased();
    } catch (err) {
      if (err instanceof ApiError && err.code === "transactions_mapped") {
        const count = typeof err.body?.count === "number" ? err.body.count : 0;
        setPendingDelete({ categoryId: c.id, categoryName: c.name, mappedCount: count, stage: "choice" });
      } else {
        toast.show({ message: messageForError(err), variant: "error" });
      }
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete(decision: { reassignTo?: string; orphan?: boolean }) {
    if (!pendingDelete) return;
    setBusy(true);
    try {
      const res = await api.budgetMethod.targets.deleteZeroBasedCategory(
        pendingDelete.categoryId,
        decision,
      );
      toast.show({
        message:
          res.transactionsOrphaned > 0
            ? `Deleted ${pendingDelete.categoryName} — ${res.transactionsOrphaned} transactions need to be recategorized`
            : `Deleted ${pendingDelete.categoryName}`,
        variant: "success",
      });
      setPendingDelete(null);
      invalidateZeroBased();
    } catch (err) {
      toast.show({ message: messageForError(err), variant: "error" });
    } finally {
      setBusy(false);
    }
  }

  if (summary.isError) {
    return (
      <Screen>
        <Header title="Categories" />
        <ErrorState onRetry={() => void summary.refetch()} />
      </Screen>
    );
  }

  return (
    <Screen>
      <Header title="Categories" />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 16 }}>
        {summary.isLoading ? (
          <Card>{[0, 1, 2, 3, 4].map((i) => <SkeletonRow key={i} />)}</Card>
        ) : (
          <>
            {groups.map((group) => (
              <View key={group} className="mb-4">
                <Text className="mb-2 font-sans text-xs font-semibold uppercase text-muted-foreground">
                  {group}
                </Text>
                <View className="gap-2">
                  {categories.filter((c) => c.group === group).map((c) =>
                    editingId === c.id ? (
                      <Card key={c.id}>
                        <Input
                          value={editName}
                          onChangeText={setEditName}
                          placeholder="Category name"
                          accessibilityLabel="Category name"
                          autoFocus
                        />
                        <View className="mt-2">
                          <CurrencyInput
                            valueCents={editBudgetCents}
                            onChangeCents={setEditBudgetCents}
                            accessibilityLabel={`Monthly budget for ${c.name}`}
                          />
                        </View>
                        <View className="mt-3 flex-row gap-3">
                          <View className="flex-1">
                            <Button size="sm" onPress={() => void commitEdit()}>
                              Done
                            </Button>
                          </View>
                          <View className="flex-1">
                            <Button size="sm" variant="secondary" onPress={() => setEditingId(null)}>
                              Cancel
                            </Button>
                          </View>
                        </View>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Link ${c.name} to a goal or debt`}
                          onPress={() => { setEditingId(null); setLinkSheetFor(c.id); }}
                          className="mt-3 items-start justify-center"
                          style={{ minHeight: MIN_TOUCH_TARGET }}
                        >
                          <Text className="font-sans text-sm font-semibold" style={{ color: colors.primary }}>
                            {c.linkedTarget ? `Linked to ${c.linkedTarget.name} · change` : "Link to a goal or debt"}
                          </Text>
                        </Pressable>
                      </Card>
                    ) : (
                      <ReanimatedSwipeable
                        key={c.id}
                        friction={2}
                        rightThreshold={60}
                        overshootRight={false}
                        renderRightActions={() => (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`Delete ${c.name}`}
                            disabled={busy}
                            onPress={() => void requestDelete(c)}
                            className="items-center justify-center rounded-2xl px-6"
                            style={{ backgroundColor: colors.danger, minHeight: MIN_TOUCH_TARGET }}
                          >
                            <Text className="font-sans text-sm font-semibold text-white">Delete</Text>
                          </Pressable>
                        )}
                      >
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Edit ${c.name}`}
                          onPress={() => startEdit(c)}
                          className="flex-row items-center justify-between rounded-2xl border border-border bg-surface px-4 active:opacity-80"
                          style={{ minHeight: MIN_TOUCH_TARGET + 12 }}
                        >
                          <View className="flex-1 pr-3">
                            <Text className="font-sans text-base text-foreground" numberOfLines={1}>
                              {c.name}
                            </Text>
                            <Text className="font-sans text-xs text-muted-foreground">
                              {formatCurrency(c.spentCents)} spent this month
                            </Text>
                            {c.linkedTarget ? (
                              <Text className="font-sans text-xs" style={{ color: colors.primary }} numberOfLines={1}>
                                → {c.linkedTarget.name}
                              </Text>
                            ) : null}
                          </View>
                          <Text className="font-sans text-base font-semibold text-foreground">
                            {formatCurrency(c.budgetCents)}
                          </Text>
                        </Pressable>
                      </ReanimatedSwipeable>
                    ),
                  )}
                </View>
              </View>
            ))}

            {adding ? (
              <Card>
                <Input
                  value={newGroup}
                  onChangeText={setNewGroup}
                  placeholder="Group (e.g. Housing)"
                  accessibilityLabel="Category group"
                />
                <View className="mt-2">
                  <Input
                    value={newName}
                    onChangeText={setNewName}
                    placeholder="Category name"
                    accessibilityLabel="New category name"
                  />
                </View>
                <View className="mt-2">
                  <CurrencyInput
                    valueCents={newBudgetCents}
                    onChangeCents={setNewBudgetCents}
                    accessibilityLabel="Monthly budget for the new category"
                  />
                </View>
                <View className="mt-3 flex-row gap-3">
                  <View className="flex-1">
                    <Button size="sm" loading={busy} onPress={() => void addCategory()}>
                      Add
                    </Button>
                  </View>
                  <View className="flex-1">
                    <Button size="sm" variant="secondary" onPress={() => setAdding(false)}>
                      Cancel
                    </Button>
                  </View>
                </View>
              </Card>
            ) : (
              <Button variant="secondary" onPress={() => setAdding(true)}>
                Add category
              </Button>
            )}
          </>
        )}
      </ScrollView>

      {/* Income vs assigned, pinned under the list — advisory only. */}
      {summary.data ? (
        <View className="border-t border-border bg-surface px-4 py-3">
          <View className="flex-row items-center justify-between">
            <Text className="font-sans text-xs text-muted-foreground">Monthly income</Text>
            <Text className="font-sans text-sm font-semibold text-foreground">
              {incomeCents !== null ? formatCurrency(incomeCents) : "Not set"}
            </Text>
          </View>
          <View className="mt-1 flex-row items-center justify-between">
            <Text className="font-sans text-xs text-muted-foreground">Total budgeted</Text>
            <Text className="font-sans text-sm font-semibold text-foreground">
              {formatCurrency(totalBudgetedCents)}
            </Text>
          </View>
          {differenceCents !== null ? (
            <View className="mt-1 flex-row items-center justify-between">
              <Text className="font-sans text-xs text-muted-foreground">
                {differenceCents === 0
                  ? "Every dollar assigned"
                  : differenceCents > 0
                    ? `${formatCurrency(differenceCents)} left to assign`
                    : `Over-assigned by ${formatCurrency(-differenceCents)}`}
              </Text>
              <Text
                className="font-sans text-sm font-bold"
                style={{
                  color:
                    differenceCents === 0
                      ? colors.success
                      : differenceCents > 0
                        ? colors.warning
                        : colors.danger,
                }}
              >
                {formatCurrency(differenceCents)}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}

      {/* Delete flow: choice sheet, then (optionally) target-category sheet. */}
      <ActionSheet
        isOpen={pendingDelete?.stage === "choice"}
        onClose={() => setPendingDelete(null)}
        title={
          pendingDelete
            ? `${pendingDelete.mappedCount} transactions this month are assigned to ${pendingDelete.categoryName}. What should happen to them?`
            : ""
        }
        actions={[
          {
            label: "Move to another category",
            onPress: () => setPendingDelete((p) => (p ? { ...p, stage: "pick-target" } : p)),
          },
          {
            label: "Leave as uncategorized",
            variant: "danger",
            onPress: () => void confirmDelete({ orphan: true }),
          },
        ]}
      />
      <ActionSheet
        isOpen={pendingDelete?.stage === "pick-target"}
        onClose={() => setPendingDelete(null)}
        title={pendingDelete ? `Move ${pendingDelete.categoryName}'s transactions to…` : ""}
        actions={categories
          .filter((c) => c.id !== pendingDelete?.categoryId)
          .slice(0, 12)
          .map((c) => ({
            label: c.name,
            onPress: () => void confirmDelete({ reassignTo: c.id }),
          }))}
      />

      {linkSheetCategory ? (
        <BucketLinkSheet
          isOpen
          onClose={() => setLinkSheetFor(null)}
          method="zero_based"
          bucketId={linkSheetCategory.id}
          bucketName={linkSheetCategory.name}
          linked={linkSheetCategory.linkedTarget ?? null}
        />
      ) : null}
    </Screen>
  );
}
