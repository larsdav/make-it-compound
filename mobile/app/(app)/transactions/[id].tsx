import { useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import {
  calcPercentUsed,
  currentMonthKey,
  monthLabel,
  parseApiDate,
  type Category,
  type Transaction,
} from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { trackEvent } from "@/lib/analytics";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { CategoryPickerSheet } from "@/components/CategoryPickerSheet";
import { MethodBucketCard } from "@/components/MethodBucketCard";
import {
  ActionSheet,
  Badge,
  Button,
  Card,
  CurrencyDisplay,
  ErrorState,
  Input,
  MerchantAvatar,
  useToast,
} from "@/components/ui";
import { TransactionDetailSkeleton } from "@/components/skeletons";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

const NOTE_LIMIT = 500;

function formatFullDate(t: Transaction): string {
  const date = parseApiDate(t.date);
  const dateStr = new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(date);
  // Posting dates are timezone-less days; createdAt carries the sync time.
  const created = new Date(t.createdAt);
  const timeStr = Number.isNaN(created.getTime())
    ? null
    : new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(created);
  return timeStr ? `${dateStr} at ${timeStr}` : dateStr;
}

export default function TransactionDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const detailKey = queryKeys.transactions.detail(id);
  const txnQuery = useQuery({
    queryKey: detailKey,
    queryFn: () => api.transactions.get(id),
    staleTime: 2 * 60 * 1000,
  });

  const categoriesQuery = useQuery({
    queryKey: queryKeys.categories,
    queryFn: api.categories.list,
    staleTime: 10 * 60 * 1000,
  });
  const catById = useMemo(
    () => new Map((categoriesQuery.data?.categories ?? []).map((c) => [c.id, c])),
    [categoriesQuery.data],
  );

  const accountsQuery = useQuery({
    queryKey: queryKeys.accounts,
    queryFn: api.accounts.list,
    staleTime: 15 * 60 * 1000,
  });

  const month = currentMonthKey();
  const isCurrentMonth = txnQuery.data?.date.slice(0, 7) === month;
  const budgetQuery = useQuery({
    queryKey: queryKeys.budget.month(month),
    queryFn: () => api.budget.get(`${month}-01`),
    staleTime: 10 * 60 * 1000,
    enabled: isCurrentMonth,
  });

  const update = useMutation({
    mutationFn: (patch: { categoryId?: string; notes?: string; excludedFromRate?: boolean; createRule?: boolean }) =>
      api.transactions.update(id, patch),
    onMutate: async (patch) => {
      await queryClient.cancelQueries({ queryKey: detailKey });
      const previous = queryClient.getQueryData<Transaction>(detailKey);
      queryClient.setQueryData<Transaction>(detailKey, (old) =>
        old
          ? {
              ...old,
              categoryId: patch.categoryId ?? old.categoryId,
              notes: patch.notes ?? old.notes,
              excludedFromRate: patch.excludedFromRate ?? old.excludedFromRate,
            }
          : old,
      );
      return { previous };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(detailKey, ctx.previous);
      toast.show({ message: messageForError(err), variant: "error" });
    },
    onSuccess: (_data, vars) => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      if (vars.categoryId) {
        trackEvent("transaction_categorized");
        void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
        void queryClient.invalidateQueries({ queryKey: queryKeys.budget.all });
        // A category link (migration 0098) may have auto-assigned the method
        // bucket server-side — refresh the method summaries + this detail's
        // methodBucket fields.
        void queryClient.invalidateQueries({ queryKey: ["budget-method"] });
        void queryClient.invalidateQueries({ queryKey: detailKey });
      }
      if (vars.createRule) {
        // The rule back-applies across history server-side — refresh the
        // rules list and every transaction list so the change shows up.
        void queryClient.invalidateQueries({ queryKey: queryKeys.categoryRules });
        toast.show({
          message: "Rule saved — applied to matching transactions.",
          variant: "success",
        });
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.transactions.all });
    },
  });

  const remove = useMutation({
    mutationFn: () => api.transactions.delete(id),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      // Deleting changes spend/income totals — refresh the lists, budget, and
      // dashboard (the server busts its caches too).
      void queryClient.invalidateQueries({ queryKey: queryKeys.transactions.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.budget.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      toast.show({ message: "Transaction deleted.", variant: "success" });
      router.back();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  if (txnQuery.isLoading) {
    return (
      <Screen>
        <Header title="Transaction" />
        <TransactionDetailSkeleton />
      </Screen>
    );
  }
  if (txnQuery.isError || !txnQuery.data) {
    return (
      <Screen>
        <Header title="Transaction" />
        <ErrorState
          title="Couldn't load this transaction"
          body="It may have been removed, or the connection dropped."
          onRetry={() => void txnQuery.refetch()}
        />
      </Screen>
    );
  }

  const t = txnQuery.data;
  const category = t.categoryId ? catById.get(t.categoryId) : undefined;
  const account = (accountsQuery.data?.accounts ?? []).find((a) => a.id === t.accountId);
  const budgetRow = (budgetQuery.data?.budgets ?? []).find((b) => b.categoryId === t.categoryId);
  const budgetPct =
    budgetRow && budgetRow.amountCents + budgetRow.rolloverCents > 0 && t.amountCents > 0
      ? Math.round(
          calcPercentUsed(t.amountCents, budgetRow.amountCents + budgetRow.rolloverCents),
        )
      : null;

  return (
    <Screen>
      <Header title={t.pending ? "Pending transaction" : "Transaction"} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}>
        <View className="items-center py-4">
          <View className="mb-3">
            <MerchantAvatar logoUrl={t.logoUrl} icon={category?.icon} color={category?.color} size={56} />
          </View>
          <CurrencyDisplay amountCents={-t.amountCents} size="display" colorCoded showSign={t.amountCents < 0} />
          <Text className="mt-2 text-center font-sans text-xl font-semibold text-foreground">
            {t.merchantName ?? t.name}
          </Text>
          <Text className="mt-1 font-sans text-sm text-muted-foreground">{formatFullDate(t)}</Text>
        </View>

        {/* Account */}
        <Card style={{ marginBottom: 12 }}>
          <Text className="font-sans text-xs text-muted-foreground">Account</Text>
          <Text className="mt-1 font-sans text-base text-foreground">
            {account
              ? `${account.institutionName ?? account.name}${account.mask ? ` ••${account.mask}` : ""}`
              : "—"}
          </Text>
        </Card>

        {/* Category */}
        <Card style={{ marginBottom: 12 }}>
          <Text className="font-sans text-xs text-muted-foreground">Category</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Change category"
            onPress={() => setPickerOpen(true)}
            className="mt-2 flex-row items-center justify-between active:opacity-70"
            style={{ minHeight: MIN_TOUCH_TARGET }}
          >
            <View className="flex-row items-center gap-2">
              <Text className="text-xl">{category?.icon ?? "💳"}</Text>
              <Badge
                label={category?.name ?? "Uncategorized"}
                variant={category ? "info" : "warning"}
                size="md"
              />
            </View>
            <Text className="font-sans text-sm font-semibold text-primary">Change</Text>
          </Pressable>
          <Text className="mt-2 font-sans text-xs text-muted-foreground">
            {category ? "Manually categorized" : "Not categorized yet"}
          </Text>
          {category ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Always use ${category.name} for ${t.merchantName ?? t.name}`}
              disabled={update.isPending}
              onPress={() => update.mutate({ categoryId: category.id, createRule: true })}
              className="mt-2 active:opacity-70"
              style={{ minHeight: MIN_TOUCH_TARGET, justifyContent: "center" }}
            >
              <Text className="font-sans text-sm font-semibold text-primary">
                Always use this category for {t.merchantName ?? t.name}
              </Text>
              <Text className="mt-0.5 font-sans text-xs text-muted-foreground">
                Creates a rule and re-categorizes matching transactions. Variety
                stores like Amazon are skipped — assign those each time.
              </Text>
            </Pressable>
          ) : null}
        </Card>

        {/* Method bucket assignment (mapping-table methods only — the card
            renders nothing for plan-ahead/PYF/no-method). Mirrors the web
            transactions-list chip; manual wins over AI. */}
        <MethodBucketCard
          transactionId={t.id}
          currentName={t.methodBucket ?? null}
          currentId={t.methodBucketId ?? null}
          categoryId={t.categoryId}
          categoryName={category?.name ?? null}
          merchant={t.merchantName ?? t.name}
        />

        {/* Note */}
        <Card style={{ marginBottom: 12 }}>
          <Text className="mb-2 font-sans text-xs text-muted-foreground">Note</Text>
          <Input
            multiline
            placeholder="Add a note..."
            value={noteDraft ?? t.notes ?? ""}
            maxLength={NOTE_LIMIT}
            autoCapitalize="sentences"
            onChangeText={setNoteDraft}
            onBlur={() => {
              if (noteDraft !== null && noteDraft !== (t.notes ?? "")) {
                update.mutate({ notes: noteDraft });
              }
              setNoteDraft(null);
            }}
            style={{ minHeight: 72, textAlignVertical: "top", paddingTop: 10 }}
          />
          <Text className="mt-1 self-end font-sans text-xs text-muted-foreground">
            {(noteDraft ?? t.notes ?? "").length}/{NOTE_LIMIT}
          </Text>
        </Card>

        {/* Budget impact — hidden for one-offs, which don't count against the
            category envelope. */}
        {budgetPct !== null && category && isCurrentMonth && !t.excludedFromRate ? (
          <Card style={{ marginBottom: 12, backgroundColor: colors.muted }}>
            <Text className="font-sans text-sm text-foreground">
              This used {budgetPct}% of your {category.name} budget for {monthLabel(month)}.
            </Text>
          </Card>
        ) : null}

        {/* Flag (one-off — excluded from budget categories + savings rate).
            Expense-only: the flag is meaningless on income (income can't be
            marked), and dropping an income row from the savings-rate window
            corrupts the rate. Mirrors the web TransactionRow gate
            (t.amount_cents > 0); income is amountCents < 0. */}
        {t.amountCents > 0 ? (
          <Button
            variant="secondary"
            onPress={() => update.mutate({ excludedFromRate: !t.excludedFromRate })}
          >
            {t.excludedFromRate ? "Count this in my budget again" : "Mark as a one-off (kept out of budget)"}
          </Button>
        ) : null}

        {/* Delete — manual transactions only (Plaid-synced rows are immutable),
            and owner-only: a household member can edit a sibling's metadata
            (category/note/one-off above) but not delete their row, so hide it
            when `owner` is set (the server enforces this too). */}
        {t.isManual && !t.owner ? (
          <View className="mt-3">
            <Button variant="danger" loading={remove.isPending} onPress={() => setConfirmDelete(true)}>
              Delete transaction
            </Button>
          </View>
        ) : null}
      </ScrollView>

      <CategoryPickerSheet
        isOpen={pickerOpen}
        selectedId={t.categoryId}
        onClose={() => setPickerOpen(false)}
        onSelect={(c: Category) => {
          setPickerOpen(false);
          update.mutate({ categoryId: c.id });
        }}
      />

      <ActionSheet
        isOpen={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title={`Delete this transaction? "${t.merchantName ?? t.name}" will be removed permanently.`}
        actions={[
          {
            label: "Delete Transaction",
            variant: "danger",
            onPress: () => {
              setConfirmDelete(false);
              remove.mutate();
            },
          },
        ]}
      />
    </Screen>
  );
}
