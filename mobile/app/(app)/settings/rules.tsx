import { useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import {
  formatCurrency,
  type Category,
  type CategoryRule,
  type MerchantAutomapEntryResponse,
} from "@compound/shared";
import { api, ApiError } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { CategoryPickerSheet } from "@/components/CategoryPickerSheet";
import {
  ActionSheet,
  BottomSheet,
  Button,
  CurrencyInput,
  EmptyState,
  ErrorState,
  Input,
  useToast,
} from "@/components/ui";
import { TransactionRowSkeleton } from "@/components/skeletons";
import { useBudgetMethod } from "@/hooks/useBudgetMethod";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

type MatchType = "contains" | "startsWith" | "exact";

const MATCH_OPTIONS: { value: MatchType; label: string }[] = [
  { value: "contains",   label: "contains" },
  { value: "startsWith", label: "starts with" },
  { value: "exact",      label: "exactly matches" },
];

const MATCH_LABELS: Record<string, string> = {
  contains: "contains",
  startsWith: "starts with",
  startswith: "starts with",
  exact: "exactly matches",
};

const ISSUE_COLOR: Record<string, string> = {
  error: colors.danger,
  warning: colors.warning,
  info: colors.mutedForeground,
};

function RuleRow({
  rule,
  category,
  onDelete,
}: {
  rule: CategoryRule;
  category: Category | undefined;
  onDelete: () => void;
}) {
  return (
    <View
      className="border-b border-border px-4 py-2.5"
      style={{ backgroundColor: colors.surface, opacity: rule.fires ? 1 : 0.65 }}
    >
      <View className="flex-row items-center gap-2">
        <View className="flex-1">
          <Text className="font-sans text-sm text-foreground">
            If name <Text className="font-medium text-muted-foreground">{MATCH_LABELS[rule.matchType] ?? "contains"}</Text>{" "}
            <Text className="font-semibold">{rule.pattern}</Text>
            {rule.amountCents != null ? (
              <Text className="text-muted-foreground">
                {" "}and is exactly <Text className="font-medium text-foreground">{formatCurrency(rule.amountCents)}</Text>
              </Text>
            ) : null}
          </Text>
          <View className="mt-1 flex-row flex-wrap items-center gap-2">
            {rule.smart ? (
              <Text
                className="rounded px-1.5 py-0.5 font-sans text-[10px] font-bold uppercase"
                style={{ backgroundColor: `${colors.primary}1A`, color: colors.primary }}
              >
                smart
              </Text>
            ) : null}
            {category ? (
              <View
                className="flex-row items-center gap-1 rounded-full px-2 py-0.5"
                style={{ backgroundColor: `${category.color ?? colors.categoryFallback}20` }}
              >
                <Text className="font-sans text-xs font-medium" style={{ color: category.color ?? colors.categoryFallback }}>
                  {category.icon ?? ""} {category.name}
                </Text>
              </View>
            ) : null}
          </View>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Delete rule ${rule.pattern}`}
          onPress={onDelete}
          className="items-center justify-center active:opacity-70"
          style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET }}
        >
          <Text className="font-sans text-sm font-semibold" style={{ color: colors.danger }}>
            Delete
          </Text>
        </Pressable>
      </View>
      {rule.issues.map((issue, i) => (
        <Text
          key={i}
          className="mt-1 rounded-lg px-2 py-1 font-sans text-xs"
          style={{ color: ISSUE_COLOR[issue.level] ?? colors.mutedForeground, backgroundColor: colors.muted }}
        >
          {issue.message}
        </Text>
      ))}
    </View>
  );
}

function AutomapRow({
  entry,
  actionLabel,
  onToggle,
}: {
  entry: MerchantAutomapEntryResponse;
  actionLabel: string;
  onToggle: () => void;
}) {
  return (
    <View
      className="flex-row items-center justify-between border-b border-border px-4 py-2.5"
      style={{ backgroundColor: colors.surface }}
    >
      <Text className="flex-1 font-sans text-sm text-foreground">
        {entry.merchantLabel}
        {entry.isDefault ? (
          <Text className="font-sans text-xs text-muted-foreground"> · default</Text>
        ) : null}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${actionLabel} ${entry.merchantLabel}`}
        onPress={onToggle}
        className="items-center justify-center active:opacity-70"
        style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET, paddingHorizontal: 4 }}
      >
        <Text className="font-sans text-sm font-semibold" style={{ color: colors.primary }}>
          {actionLabel}
        </Text>
      </Pressable>
    </View>
  );
}

export default function RulesSettingsScreen() {
  const toast = useToast();
  const bm = useBudgetMethod();
  const [addOpen, setAddOpen] = useState(false);
  const [pattern, setPattern] = useState("");
  const [matchType, setMatchType] = useState<MatchType>("contains");
  const [amountCents, setAmountCents] = useState<number | null>(null);
  const [category, setCategory] = useState<Category | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<CategoryRule | null>(null);

  const rulesQuery = useQuery({
    queryKey: queryKeys.categoryRules,
    queryFn: api.categoryRules.list,
    staleTime: 5 * 60 * 1000,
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

  const rules = rulesQuery.data?.rules ?? [];
  const patternRules = rules.filter((r) => !r.smart);
  const smartRules = rules.filter((r) => r.smart);
  const errorCount = rulesQuery.data?.errorCount ?? 0;
  const warningCount = rulesQuery.data?.warningCount ?? 0;

  const create = useMutation({
    mutationFn: () =>
      api.categoryRules.create({
        pattern: pattern.trim(),
        matchType,
        categoryId: category?.id ?? "",
        amountCents,
      }),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setAddOpen(false);
      setPattern("");
      setAmountCents(null);
      setCategory(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.categoryRules });
    },
    onError: (err) => {
      // Stable codes from the shared validator — show its actionable copy
      // (e.g. "Venmo … needs an exact amount") rather than a generic message.
      const msg =
        err instanceof ApiError && (err.code === "wire_needs_amount" || err.code === "unusable_pattern")
          ? err.message
          : messageForError(err);
      toast.show({ message: msg, variant: "error" });
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.categoryRules.delete(id),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void queryClient.invalidateQueries({ queryKey: queryKeys.categoryRules });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  // ── Merchant auto-categorization overrides (mapping-based methods only) ──
  const isMappingMethod =
    bm.method === "envelope" ||
    bm.method === "zero_based" ||
    bm.method === "fifty_thirty_twenty" ||
    bm.method === "custom";
  const [newAbstainMerchant, setNewAbstainMerchant] = useState("");

  const automapQuery = useQuery({
    queryKey: queryKeys.merchantAutomap,
    queryFn: api.merchantAutomap.list,
    staleTime: 5 * 60 * 1000,
    enabled: isMappingMethod,
  });

  const setAutomap = useMutation({
    mutationFn: ({ merchant, abstain }: { merchant: string; abstain: boolean }) =>
      api.merchantAutomap.set(merchant, abstain),
    onSuccess: (data) => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      queryClient.setQueryData(queryKeys.merchantAutomap, data);
      setNewAbstainMerchant("");
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const automapEntries = automapQuery.data?.merchants ?? [];
  const abstained = automapEntries.filter((e) => e.abstain);
  const autoMapped = automapEntries.filter((e) => !e.abstain);

  const apply = useMutation({
    mutationFn: api.categoryRules.apply,
    onSuccess: ({ applied }) => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      toast.show({
        message:
          applied === 0
            ? "No uncategorized transactions matched."
            : `Applied rules to ${applied} transaction${applied === 1 ? "" : "s"}`,
        variant: "success",
      });
      if (applied > 0) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.transactions.all });
        void queryClient.invalidateQueries({ queryKey: queryKeys.budget.all });
        void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      }
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  return (
    <Screen>
      <Header title="Auto-Categorization" />
      {rulesQuery.isLoading || categoriesQuery.isLoading ? (
        <View>
          {[0, 1, 2, 3, 4].map((i) => (
            <TransactionRowSkeleton key={i} delay={i * 80} />
          ))}
        </View>
      ) : rulesQuery.isError ? (
        <ErrorState onRetry={() => void rulesQuery.refetch()} />
      ) : (
        <ScrollView contentContainerStyle={{ paddingBottom: 96 }}>
          <Text className="px-4 pt-1 font-sans text-xs text-muted-foreground">
            Rules auto-assign categories by merchant name — applied during sync and via
            &quot;Apply rules&quot; below.
          </Text>

          {/* PYF note (web parity): categories never gate PYF spending. */}
          {bm.method === "pay_yourself_first" && bm.isSetupComplete ? (
            <View className="mx-4 mt-3 rounded-2xl bg-muted px-4 py-3">
              <Text className="font-sans text-xs text-muted-foreground">
                Your Pay Yourself First budget doesn&apos;t use categories, so rules here only
                affect analytics, taxes, and reports — never your available-to-spend.
              </Text>
            </View>
          ) : null}

          {errorCount > 0 || warningCount > 0 ? (
            <View className="mx-4 mt-3 rounded-2xl px-4 py-3" style={{ backgroundColor: colors.warningSurface }}>
              <Text className="font-sans text-sm font-semibold" style={{ color: colors.warning }}>
                Some rules need attention
              </Text>
              {errorCount > 0 ? (
                <Text className="mt-0.5 font-sans text-xs" style={{ color: colors.warning }}>
                  {errorCount} rule{errorCount === 1 ? "" : "s"} will never match — most often a
                  Venmo/Zelle rule with no amount.
                </Text>
              ) : null}
              {warningCount > 0 ? (
                <Text className="mt-0.5 font-sans text-xs" style={{ color: colors.warning }}>
                  {warningCount} rule{warningCount === 1 ? "" : "s"} conflict for the same merchant —
                  keep one so categorization is predictable.
                </Text>
              ) : null}
            </View>
          ) : null}

          <View className="flex-row items-center justify-between px-4 pt-4">
            <Text className="font-sans text-xs font-semibold uppercase text-muted-foreground">
              {patternRules.length} rule{patternRules.length === 1 ? "" : "s"}
            </Text>
            <Button
              variant="ghost"
              size="sm"
              onPress={() => apply.mutate()}
              loading={apply.isPending}
              disabled={rules.length === 0}
            >
              Apply rules to uncategorized
            </Button>
          </View>

          {patternRules.length === 0 ? (
            <EmptyState
              icon="🪄"
              title="No rules yet"
              body='Add a rule like "Whole Foods → Groceries" and new transactions categorize themselves.'
              action={{ label: "Add Rule", onPress: () => setAddOpen(true) }}
            />
          ) : (
            patternRules.map((rule) => (
              <RuleRow
                key={rule.id}
                rule={rule}
                category={catById.get(rule.categoryId)}
                onDelete={() => setDeleteTarget(rule)}
              />
            ))
          )}

          {smartRules.length > 0 ? (
            <>
              <Text className="mb-1 mt-5 px-4 font-sans text-xs font-semibold uppercase text-muted-foreground">
                Smart rules ({smartRules.length})
              </Text>
              <Text className="mb-1 px-4 font-sans text-xs text-muted-foreground">
                Learned automatically when you re-categorize — these match by merchant identity, so
                they keep working when the name changes slightly.
              </Text>
              {smartRules.map((rule) => (
                <RuleRow
                  key={rule.id}
                  rule={rule}
                  category={catById.get(rule.categoryId)}
                  onDelete={() => setDeleteTarget(rule)}
                />
              ))}
            </>
          ) : null}

          {/* Never auto-categorize (web parity — mapping-based methods only) */}
          {isMappingMethod ? (
            <View className="mt-6">
              <Text className="px-4 font-sans text-xs font-semibold uppercase text-muted-foreground">
                Never auto-categorize
              </Text>
              <Text className="mb-1 mt-1 px-4 font-sans text-xs text-muted-foreground">
                Stores like Amazon sell across too many categories for any single budget
                envelope to be right, so they&apos;re left for you to assign on each transaction.
              </Text>

              <View className="flex-row items-center gap-2 px-4 pt-2">
                <View className="flex-1">
                  <Input
                    value={newAbstainMerchant}
                    onChangeText={setNewAbstainMerchant}
                    placeholder="Add a merchant (e.g. Amazon)"
                    maxLength={200}
                    autoCorrect={false}
                  />
                </View>
                <Button
                  size="sm"
                  onPress={() =>
                    setAutomap.mutate({ merchant: newAbstainMerchant.trim(), abstain: true })
                  }
                  loading={setAutomap.isPending}
                  disabled={newAbstainMerchant.trim().length === 0}
                >
                  Add
                </Button>
              </View>

              {abstained.map((e) => (
                <AutomapRow
                  key={e.merchantNormalized}
                  entry={e}
                  actionLabel="Auto-categorize"
                  onToggle={() => setAutomap.mutate({ merchant: e.merchantLabel, abstain: false })}
                />
              ))}

              {autoMapped.length > 0 ? (
                <>
                  <Text className="mb-1 mt-4 px-4 font-sans text-xs font-semibold uppercase text-muted-foreground">
                    Auto-categorized
                  </Text>
                  {autoMapped.map((e) => (
                    <AutomapRow
                      key={e.merchantNormalized}
                      entry={e}
                      actionLabel="Never"
                      onToggle={() => setAutomap.mutate({ merchant: e.merchantLabel, abstain: true })}
                    />
                  ))}
                </>
              ) : null}
            </View>
          ) : null}
        </ScrollView>
      )}

      <View className="absolute bottom-3 left-4 right-4">
        <Button onPress={() => setAddOpen(true)}>Add rule</Button>
      </View>

      {/* New rule sheet */}
      <BottomSheet isOpen={addOpen} onClose={() => setAddOpen(false)} snapPoints={[0.75, 0.95]}>
        <ScrollView className="px-4" keyboardShouldPersistTaps="handled">
          <Text className="mb-3 font-sans text-lg font-semibold text-foreground">New rule</Text>
          <Input
            label="If merchant name…"
            value={pattern}
            onChangeText={setPattern}
            placeholder="e.g. Amazon, Whole Foods"
            maxLength={200}
            autoCorrect={false}
          />
          <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">Match type</Text>
          <View className="flex-row flex-wrap gap-2">
            {MATCH_OPTIONS.map(({ value, label }) => (
              <Pressable
                key={value}
                accessibilityRole="button"
                accessibilityState={{ selected: matchType === value }}
                onPress={() => setMatchType(value)}
                className="items-center justify-center rounded-full px-4"
                style={{
                  minHeight: MIN_TOUCH_TARGET - 8,
                  backgroundColor: matchType === value ? colors.primary : colors.surface,
                  borderWidth: 1,
                  borderColor: matchType === value ? colors.primary : colors.border,
                }}
              >
                <Text
                  className="font-sans text-sm font-medium"
                  style={{ color: matchType === value ? colors.onPrimary : colors.foreground }}
                >
                  {label}
                </Text>
              </Pressable>
            ))}
          </View>

          <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">
            Amount (optional)
          </Text>
          <CurrencyInput valueCents={amountCents} onChangeCents={setAmountCents} placeholder="any" />
          <Text className="mt-1 font-sans text-xs text-muted-foreground">
            Leave blank to match any charge from this merchant. Payment apps (Venmo, Zelle, Cash
            App, PayPal) carry many kinds of charges, so a rule there must target one exact amount.
          </Text>

          <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">
            Assign category
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Pick a category"
            onPress={() => setPickerOpen(true)}
            className="flex-row items-center justify-between rounded-xl border px-3 active:opacity-70"
            style={{ minHeight: MIN_TOUCH_TARGET, borderColor: colors.border, backgroundColor: colors.surface }}
          >
            <Text className="font-sans text-sm text-foreground">
              {category ? `${category.icon ?? ""} ${category.name}`.trim() : "Select…"}
            </Text>
            <Text className="font-sans text-sm text-muted-foreground">›</Text>
          </Pressable>

          <View className="mt-5 pb-8">
            <Button
              onPress={() => create.mutate()}
              loading={create.isPending}
              disabled={pattern.trim().length === 0 || !category}
            >
              Add rule
            </Button>
          </View>
        </ScrollView>
      </BottomSheet>

      <CategoryPickerSheet
        isOpen={pickerOpen}
        selectedId={category?.id}
        onClose={() => setPickerOpen(false)}
        onSelect={(c) => {
          setCategory(c);
          setPickerOpen(false);
        }}
      />

      <ActionSheet
        isOpen={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        title={deleteTarget ? `Delete the rule for "${deleteTarget.pattern}"?` : undefined}
        actions={[
          {
            label: "Delete Rule",
            variant: "danger",
            onPress: () => {
              if (deleteTarget) remove.mutate(deleteTarget.id);
              setDeleteTarget(null);
            },
          },
        ]}
      />
    </Screen>
  );
}
