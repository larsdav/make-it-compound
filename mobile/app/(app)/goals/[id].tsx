import { useEffect, useRef, useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatCurrency, formatDate } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { maybeRequestReview } from "@/lib/store-review";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { GoalFormSheet } from "@/components/GoalFormSheet";
import { LinkRuleSheet } from "@/components/LinkRuleSheet";
import {
  ActionSheet,
  Badge,
  BottomSheet,
  BudgetProgressBar,
  Button,
  Card,
  Celebration,
  CurrencyInput,
  ErrorState,
  Input,
  useToast,
} from "@/components/ui";
import { ListDetailSkeleton } from "@/components/skeletons";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

export default function GoalDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [amountCents, setAmountCents] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [editOpen, setEditOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  // Edit/delete one contribution entry (unlinked goals only).
  const [entryEdit, setEntryEdit] = useState<{ id: string; sign: 1 | -1 } | null>(null);
  const [entryCents, setEntryCents] = useState<number | null>(null);
  const [entryNote, setEntryNote] = useState("");

  const goal = useQuery({
    queryKey: queryKeys.goals.detail(id),
    queryFn: () => api.goals.get(id),
    enabled: Boolean(id),
  });

  // Emotional peak: the goal is done and the "Completed 🎉" celebration is on
  // screen — the best moment to (maybe) ask for a store review. All gating
  // (session minimum, 120-day/version cooldowns) lives in lib/store-review.
  const goalCompleted = goal.data?.status === "completed";
  useEffect(() => {
    if (goalCompleted) maybeRequestReview("goal_completed");
  }, [goalCompleted]);

  // Separately, fire the particle burst only for a completion that happens
  // WHILE this screen is open — not for a goal that was already completed on
  // arrival (re-opening a finished goal shouldn't replay the celebration
  // every time). previousStatusRef starts `undefined` so the first status we
  // ever observe just gets recorded, never treated as a transition.
  const previousStatusRef = useRef<string | undefined>(undefined);
  const [justCompleted, setJustCompleted] = useState(false);
  useEffect(() => {
    const status = goal.data?.status;
    if (status === undefined) return;
    const previous = previousStatusRef.current;
    previousStatusRef.current = status;
    if (previous !== undefined && previous !== "completed" && status === "completed") {
      setJustCompleted(true);
    }
  }, [goal.data?.status]);

  const contribute = useMutation({
    mutationFn: (vars: { amount: number; note?: string | null }) =>
      api.goals.contribute(id, vars),
    onSuccess: async () => {
      // Light impact like the edit/delete mutations — the Success notification
      // haptic is reserved for <Celebration>, so a goal-completing
      // contribution buzzes once (at the burst), not twice.
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      setSheetOpen(false);
      setAmountCents(null);
      setNote("");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.goals.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.goals.detail(id) }),
      ]);
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const refreshGoal = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.goals.all }),
      queryClient.invalidateQueries({ queryKey: queryKeys.goals.detail(id) }),
    ]);

  const editContribution = useMutation({
    mutationFn: (vars: { entryId: string; amount: number; note: string | null }) =>
      api.goals.updateContribution(id, vars.entryId, { amount: vars.amount, note: vars.note }),
    onSuccess: async () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      setEntryEdit(null);
      await refreshGoal();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const deleteContribution = useMutation({
    mutationFn: (entryId: string) => api.goals.deleteContribution(id, entryId),
    onSuccess: async () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      setEntryEdit(null);
      await refreshGoal();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const removeGoal = useMutation({
    mutationFn: () => api.goals.remove(id),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void queryClient.invalidateQueries({ queryKey: queryKeys.goals.all });
      router.back();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const submit = (direction: 1 | -1) => {
    if (!amountCents || amountCents <= 0 || contribute.isPending) return;
    contribute.mutate({
      amount: direction * amountCents,
      note: note.trim() === "" ? null : note.trim(),
    });
  };

  if (goal.isLoading) {
    return (
      <Screen>
        <Header title="Goal" />
        <ListDetailSkeleton label="Loading goal" />
      </Screen>
    );
  }
  if (goal.isError || !goal.data) {
    return (
      <Screen>
        <Header title="Goal" />
        <ErrorState onRetry={() => void goal.refetch()} />
      </Screen>
    );
  }

  const g = goal.data;
  const percent = g.targetAmount > 0
    ? Math.min(Math.round((g.currentAmount / g.targetAmount) * 100), 100)
    : 0;
  const completed = g.status === "completed";

  return (
    <Screen>
      <Header
        title={g.title}
        right={
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Edit goal"
            onPress={() => setEditOpen(true)}
            className="items-center justify-center active:opacity-70"
            style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET }}
          >
            <Text className="font-sans text-sm font-semibold text-primary">Edit</Text>
          </Pressable>
        }
      />
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32 }}
        refreshControl={
          <RefreshControl
            refreshing={goal.isRefetching}
            onRefresh={() => void goal.refetch()}
            tintColor={colors.primary}
          />
        }
      >
        <Card>
          <View className="items-center py-2">
            <Text className="text-4xl">{g.emoji ?? "🎯"}</Text>
            {completed ? (
              <View className="mt-2">
                <Badge label="Completed 🎉" variant="success" size="md" />
              </View>
            ) : null}
            <Text className="mt-3 font-sans text-3xl font-bold text-foreground">
              {formatCurrency(g.currentAmount)}
            </Text>
            <Text className="font-sans text-sm text-muted-foreground">
              of {formatCurrency(g.targetAmount)} · {percent}%
            </Text>
            <View className="mt-4 w-full">
              <BudgetProgressBar spentCents={g.currentAmount} budgetedCents={g.targetAmount} />
            </View>
            {g.targetDate ? (
              <Text className="mt-2 font-sans text-xs text-muted-foreground">
                Target date {formatDate(g.targetDate)}
              </Text>
            ) : null}
            <Celebration trigger={justCompleted} />
          </View>
        </Card>

        {!completed ? (
          <View className="mt-4 gap-2">
            <Button onPress={() => setSheetOpen(true)}>Add money</Button>
            <Button variant="ghost" size="sm" onPress={() => setLinkOpen(true)}>
              Auto-apply from a merchant
            </Button>
          </View>
        ) : null}

        <Text className="mb-2 mt-6 font-sans text-base font-semibold text-foreground">
          Contributions
        </Text>
        <Card style={{ paddingVertical: 4 }}>
          {g.contributions.length === 0 ? (
            <Text className="py-6 text-center font-sans text-sm text-muted-foreground">
              No contributions yet — add your first one above.
            </Text>
          ) : (
            g.contributions.map((c, i) => {
              const editable = g.accountId === null;
              const openEntryEdit = () => {
                setEntryEdit({ id: c.id, sign: c.amount_cents < 0 ? -1 : 1 });
                setEntryCents(Math.abs(c.amount_cents));
                setEntryNote(c.note ?? "");
              };
              return (
                <Pressable
                  key={c.id}
                  accessibilityRole={editable ? "button" : undefined}
                  accessibilityLabel={editable ? `Edit contribution from ${formatDate(c.contributed_at)}` : undefined}
                  disabled={!editable}
                  onPress={openEntryEdit}
                  className={`flex-row items-center justify-between py-3 ${
                    i > 0 ? "border-t border-border" : ""
                  } ${editable ? "active:opacity-70" : ""}`}
                  style={{ minHeight: MIN_TOUCH_TARGET }}
                >
                  <View className="flex-1 pr-2">
                    <Text className="font-sans text-sm text-foreground">
                      {formatDate(c.contributed_at)}
                    </Text>
                    {c.note ? (
                      <Text className="font-sans text-xs text-muted-foreground" numberOfLines={2}>
                        {c.note}
                      </Text>
                    ) : null}
                  </View>
                  <View className="flex-row items-center gap-1">
                    <Text
                      className="font-sans text-sm font-semibold"
                      style={{ color: c.amount_cents >= 0 ? colors.success : colors.danger }}
                    >
                      {formatCurrency(c.amount_cents, { showSign: true })}
                    </Text>
                    {editable ? (
                      <Text className="font-sans text-base text-muted-foreground"> ›</Text>
                    ) : null}
                  </View>
                </Pressable>
              );
            })
          )}
        </Card>

        <Pressable
          accessibilityRole="button"
          onPress={() => setDeleteOpen(true)}
          className="mt-6 items-center justify-center active:opacity-70"
          style={{ minHeight: MIN_TOUCH_TARGET }}
        >
          <Text className="font-sans text-sm font-medium" style={{ color: colors.danger }}>
            Delete this goal
          </Text>
        </Pressable>
      </ScrollView>

      <BottomSheet isOpen={sheetOpen} onClose={() => setSheetOpen(false)}>
        <View className="gap-4 px-4 pb-6">
          <Text className="font-sans text-lg font-semibold text-foreground">
            Add to {g.title}
          </Text>
          <CurrencyInput
            label="Amount"
            valueCents={amountCents}
            onChangeCents={setAmountCents}
            autoFocus
          />
          <Input
            label="Note (optional)"
            value={note}
            onChangeText={setNote}
            maxLength={200}
            placeholder="e.g. Tax refund"
          />
          <Button
            onPress={() => submit(1)}
            loading={contribute.isPending}
            disabled={!amountCents || amountCents <= 0}
          >
            Add money
          </Button>
          <Pressable
            accessibilityRole="button"
            onPress={() => submit(-1)}
            disabled={!amountCents || amountCents <= 0 || contribute.isPending}
            className="items-center justify-center active:opacity-70"
            style={{ minHeight: MIN_TOUCH_TARGET }}
          >
            <Text className="font-sans text-sm font-medium text-muted-foreground">
              Withdraw this amount instead
            </Text>
          </Pressable>
        </View>
      </BottomSheet>

      {/* Edit / delete one contribution entry (unlinked goals). */}
      <BottomSheet isOpen={entryEdit !== null} onClose={() => setEntryEdit(null)}>
        <View className="gap-4 px-4 pb-6">
          <Text className="font-sans text-lg font-semibold text-foreground">
            Edit {entryEdit?.sign === -1 ? "withdrawal" : "contribution"}
          </Text>
          <CurrencyInput
            label="Amount"
            valueCents={entryCents}
            onChangeCents={setEntryCents}
            autoFocus
          />
          <Input
            label="Note (optional)"
            value={entryNote}
            onChangeText={setEntryNote}
            maxLength={200}
          />
          <Button
            loading={editContribution.isPending}
            disabled={!entryCents || entryCents <= 0}
            onPress={() => {
              if (!entryEdit || !entryCents || entryCents <= 0) return;
              editContribution.mutate({
                entryId: entryEdit.id,
                amount: entryEdit.sign * entryCents,
                note: entryNote.trim() === "" ? null : entryNote.trim(),
              });
            }}
          >
            Save changes
          </Button>
          <Button
            variant="ghost"
            size="sm"
            loading={deleteContribution.isPending}
            onPress={() => entryEdit && deleteContribution.mutate(entryEdit.id)}
          >
            Delete this entry
          </Button>
        </View>
      </BottomSheet>

      <GoalFormSheet isOpen={editOpen} onClose={() => setEditOpen(false)} goal={g} />
      <LinkRuleSheet
        isOpen={linkOpen}
        onClose={() => setLinkOpen(false)}
        targetKind="goal"
        targetId={id}
        targetName={g.title}
      />
      <ActionSheet
        isOpen={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        title={`Delete "${g.title}"? Its contribution history goes with it.`}
        actions={[
          {
            label: "Delete Goal",
            variant: "danger",
            onPress: () => {
              setDeleteOpen(false);
              removeGoal.mutate();
            },
          },
        ]}
      />
    </Screen>
  );
}
