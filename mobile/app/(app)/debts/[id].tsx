import { useEffect, useRef, useState } from "react";
import { Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { formatCurrency } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { maybeRequestReview } from "@/lib/store-review";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { DebtFormSheet } from "@/components/DebtFormSheet";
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

function formatDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export default function DebtDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [amountCents, setAmountCents] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [editOpen, setEditOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  // Edit/delete one payment entry (unlinked debts only).
  const [entryEdit, setEntryEdit] = useState<string | null>(null);
  const [entryCents, setEntryCents] = useState<number | null>(null);
  const [entryNote, setEntryNote] = useState("");

  const debt = useQuery({
    queryKey: queryKeys.debts.detail(id),
    queryFn: () => api.debts.get(id),
    enabled: Boolean(id),
  });
  // The list row carries APR/min-payment/strategy that the lean detail
  // response omits — the edit form needs them.
  const listQuery = useQuery({
    queryKey: queryKeys.debts.all,
    queryFn: api.debts.list,
    staleTime: 5 * 60 * 1000,
  });
  const listRow = listQuery.data?.debts.find((d) => d.id === id) ?? null;

  // Emotional peak: the debt is paid off — same trigger + gating as the
  // goals screen's "Completed 🎉" moment (session minimum, 120-day/version
  // cooldowns all live in lib/store-review).
  const debtPaidOff = debt.data ? debt.data.balanceCents <= 0 : false;
  useEffect(() => {
    if (debtPaidOff) maybeRequestReview("debt_paid_off");
  }, [debtPaidOff]);

  // Separately, fire the particle burst only for a payoff that happens
  // WHILE this screen is open — not for a debt that was already paid off on
  // arrival. previousPaidOffRef starts `undefined` so the first balance we
  // ever observe just gets recorded, never treated as a transition.
  const previousPaidOffRef = useRef<boolean | undefined>(undefined);
  const [justPaidOff, setJustPaidOff] = useState(false);
  useEffect(() => {
    if (!debt.data) return;
    const paidOff = debt.data.balanceCents <= 0;
    const previous = previousPaidOffRef.current;
    previousPaidOffRef.current = paidOff;
    if (previous !== undefined && !previous && paidOff) {
      setJustPaidOff(true);
    }
  }, [debt.data]);

  const removeDebt = useMutation({
    mutationFn: () => api.debts.remove(id),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void queryClient.invalidateQueries({ queryKey: queryKeys.debts.all });
      router.back();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const refreshDebt = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.debts.all }),
      queryClient.invalidateQueries({ queryKey: queryKeys.debts.detail(id) }),
    ]);

  const pay = useMutation({
    mutationFn: (vars: { amount: number; note?: string | null }) => api.debts.pay(id, vars),
    onSuccess: async () => {
      // Light impact like the edit/delete mutations — the Success notification
      // haptic is reserved for <Celebration>, so a payoff payment buzzes once
      // (at the burst), not twice.
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      setSheetOpen(false);
      setAmountCents(null);
      setNote("");
      await refreshDebt();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const editPayment = useMutation({
    mutationFn: (vars: { entryId: string; amount: number; note: string | null }) =>
      api.debts.updatePayment(id, vars.entryId, { amount: vars.amount, note: vars.note }),
    onSuccess: async () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      setEntryEdit(null);
      await refreshDebt();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const deletePayment = useMutation({
    mutationFn: (entryId: string) => api.debts.deletePayment(id, entryId),
    onSuccess: async () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      setEntryEdit(null);
      await refreshDebt();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  if (debt.isLoading) {
    return (
      <Screen>
        <Header title="Debt" />
        <ListDetailSkeleton label="Loading debt" />
      </Screen>
    );
  }
  if (debt.isError || !debt.data) {
    return (
      <Screen>
        <Header title="Debt" />
        <ErrorState onRetry={() => void debt.refetch()} />
      </Screen>
    );
  }

  const d = debt.data;
  const paidOff = d.balanceCents <= 0;
  const paidCents = Math.max(d.originalCents - d.balanceCents, 0);

  return (
    <Screen>
      <Header
        title={d.name}
        right={
          listRow ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Edit debt"
              onPress={() => setEditOpen(true)}
              className="items-center justify-center active:opacity-70"
              style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET }}
            >
              <Text className="font-sans text-sm font-semibold text-primary">Edit</Text>
            </Pressable>
          ) : undefined
        }
      />
      <ScrollView
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32 }}
        refreshControl={
          <RefreshControl
            refreshing={debt.isRefetching}
            onRefresh={() => void debt.refetch()}
            tintColor={colors.primary}
          />
        }
      >
        <Card>
          <View className="items-center py-2">
            {paidOff ? (
              <View className="mb-2">
                <Badge label="Paid Off 🎉" variant="success" size="md" />
              </View>
            ) : null}
            <Text className="font-sans text-3xl font-bold text-foreground">
              {formatCurrency(Math.max(d.balanceCents, 0))}
            </Text>
            <Text className="font-sans text-sm text-muted-foreground">
              remaining of {formatCurrency(d.originalCents)}
            </Text>
            <View className="mt-4 w-full">
              <BudgetProgressBar spentCents={paidCents} budgetedCents={d.originalCents} />
            </View>
            <Text className="mt-2 font-sans text-xs text-muted-foreground">
              {formatCurrency(paidCents, { compact: true })} paid so far
            </Text>
            <Celebration trigger={justPaidOff} />
          </View>
        </Card>

        {!paidOff ? (
          <View className="mt-4 gap-2">
            <Button onPress={() => setSheetOpen(true)}>Log a payment</Button>
            <Button variant="ghost" size="sm" onPress={() => setLinkOpen(true)}>
              Auto-apply payments from a merchant
            </Button>
          </View>
        ) : null}

        <Text className="mb-2 mt-6 font-sans text-base font-semibold text-foreground">
          Payments
        </Text>
        <Card style={{ paddingVertical: 4 }}>
          {d.payments.length === 0 ? (
            <Text className="py-6 text-center font-sans text-sm text-muted-foreground">
              No payments logged yet.
            </Text>
          ) : (
            d.payments.map((p, i) => {
              const editable = d.accountId === null;
              const openEntryEdit = () => {
                setEntryEdit(p.id);
                setEntryCents(Math.abs(p.amount_cents));
                setEntryNote(p.note ?? "");
              };
              return (
                <Pressable
                  key={p.id}
                  accessibilityRole={editable ? "button" : undefined}
                  accessibilityLabel={editable ? `Edit payment from ${formatDate(p.paid_at)}` : undefined}
                  disabled={!editable}
                  onPress={openEntryEdit}
                  className={`flex-row items-center justify-between py-3 ${
                    i > 0 ? "border-t border-border" : ""
                  } ${editable ? "active:opacity-70" : ""}`}
                  style={{ minHeight: MIN_TOUCH_TARGET }}
                >
                  <View className="flex-1 pr-2">
                    <Text className="font-sans text-sm text-foreground">{formatDate(p.paid_at)}</Text>
                    {p.note ? (
                      <Text className="font-sans text-xs text-muted-foreground" numberOfLines={2}>
                        {p.note}
                      </Text>
                    ) : null}
                  </View>
                  <View className="flex-row items-center gap-1">
                    <Text className="font-sans text-sm font-semibold" style={{ color: colors.success }}>
                      −{formatCurrency(Math.abs(p.amount_cents))}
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
            Delete this debt
          </Text>
        </Pressable>
      </ScrollView>

      <BottomSheet isOpen={sheetOpen} onClose={() => setSheetOpen(false)}>
        <View className="gap-4 px-4 pb-6">
          <Text className="font-sans text-lg font-semibold text-foreground">
            Log a payment on {d.name}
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
            placeholder="e.g. Extra principal payment"
          />
          <Button
            onPress={() => {
              if (!amountCents || amountCents <= 0 || pay.isPending) return;
              pay.mutate({
                amount: amountCents,
                note: note.trim() === "" ? null : note.trim(),
              });
            }}
            loading={pay.isPending}
            disabled={!amountCents || amountCents <= 0}
          >
            Log payment
          </Button>
        </View>
      </BottomSheet>

      {/* Edit / delete one payment entry (unlinked debts). */}
      <BottomSheet isOpen={entryEdit !== null} onClose={() => setEntryEdit(null)}>
        <View className="gap-4 px-4 pb-6">
          <Text className="font-sans text-lg font-semibold text-foreground">Edit payment</Text>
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
            loading={editPayment.isPending}
            disabled={!entryCents || entryCents <= 0}
            onPress={() => {
              if (!entryEdit || !entryCents || entryCents <= 0) return;
              editPayment.mutate({
                entryId: entryEdit,
                amount: entryCents,
                note: entryNote.trim() === "" ? null : entryNote.trim(),
              });
            }}
          >
            Save changes
          </Button>
          <Button
            variant="ghost"
            size="sm"
            loading={deletePayment.isPending}
            onPress={() => entryEdit && deletePayment.mutate(entryEdit)}
          >
            Delete this entry
          </Button>
        </View>
      </BottomSheet>

      <DebtFormSheet isOpen={editOpen} onClose={() => setEditOpen(false)} debt={listRow} />
      <LinkRuleSheet
        isOpen={linkOpen}
        onClose={() => setLinkOpen(false)}
        targetKind="debt"
        targetId={id}
        targetName={d.name}
      />
      <ActionSheet
        isOpen={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        title={`Delete "${d.name}"? Its payment history goes with it.`}
        actions={[
          {
            label: "Delete Debt",
            variant: "danger",
            onPress: () => {
              setDeleteOpen(false);
              removeDebt.mutate();
            },
          },
        ]}
      />
    </Screen>
  );
}
