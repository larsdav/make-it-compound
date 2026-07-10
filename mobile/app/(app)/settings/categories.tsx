import { useMemo, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import type { Category } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import {
  ActionSheet,
  BottomSheet,
  Button,
  ErrorState,
  Input,
  SectionLabel,
  useToast,
} from "@/components/ui";
import { TransactionRowSkeleton } from "@/components/skeletons";
import { useBudgetMethod } from "@/hooks/useBudgetMethod";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

/** Same presets as the web manager (app/(app)/app/settings/categories). */
const PRESET_COLORS = [
  "#0E5A41", "#1C8A64", "#3b82f6", "#8b5cf6", "#f59e0b",
  "#ef4444", "#ec4899", "#06b6d4", "#84cc16", "#9C6210",
];
const PRESET_ICONS = ["🏠", "🛒", "🚗", "💊", "🎬", "🍔", "☕", "✈️", "💪", "📚", "🐾", "💰", "💳", "🎁", "🏋️", "💡", "📱", "🧴"];

/** The full set of kinds a row can carry. Users PICK only the first three;
 *  'interest'/'reward' are system-managed (auto-created on Plaid sync) and
 *  are preserved as-is on edit so renaming "Interest paid" doesn't
 *  reclassify it — same rule as the web manager. */
type CatKind = "expense" | "income" | "transfer" | "interest" | "reward";
type FlowRole = "saving" | "investing" | "debt_paydown";

const KIND_OPTIONS: { value: CatKind; label: string }[] = [
  { value: "expense",  label: "Expense" },
  { value: "income",   label: "Income" },
  { value: "transfer", label: "Transfer" },
];

const FLOW_ROLE_OPTIONS: { value: FlowRole | null; label: string }[] = [
  { value: null,           label: "None" },
  { value: "saving",       label: "Savings" },
  { value: "investing",    label: "Investing" },
  { value: "debt_paydown", label: "Debt Paydown" },
];

function kindLabel(kind: string, isIncome: boolean): string {
  switch (kind) {
    case "income":   return "Income";
    case "transfer": return "Transfer";
    case "interest": return "Interest";
    case "reward":   return "Reward";
    default:         return isIncome ? "Income" : "Expense";
  }
}

interface FormState {
  name: string;
  icon: string;
  color: string;
  kind: CatKind;
  flowRole: FlowRole | null;
}

const DEFAULT_FORM: FormState = {
  name: "",
  icon: "💳",
  color: "#3b82f6",
  kind: "expense",
  flowRole: null,
};

function formFromCategory(cat: Category): FormState {
  const kind: CatKind =
    cat.kind === "income" || cat.kind === "transfer" || cat.kind === "interest" || cat.kind === "reward"
      ? cat.kind
      : cat.isIncome ? "income" : "expense";
  const flowRole = (["saving", "investing", "debt_paydown"] as const)
    .includes(cat.flowRole as FlowRole) ? (cat.flowRole as FlowRole) : null;
  return {
    name: cat.name,
    icon: cat.icon ?? "💳",
    color: cat.color ?? "#3b82f6",
    kind,
    flowRole,
  };
}

function SelectChip({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      className="items-center justify-center rounded-full px-4"
      style={{
        minHeight: MIN_TOUCH_TARGET - 8,
        backgroundColor: active ? colors.primary : colors.surface,
        borderWidth: 1,
        borderColor: active ? colors.primary : colors.border,
      }}
    >
      <Text className="font-sans text-sm font-medium" style={{ color: active ? colors.onPrimary : colors.foreground }}>
        {label}
      </Text>
    </Pressable>
  );
}

function CategoryRow({
  cat,
  onEdit,
  onArchiveToggle,
}: {
  cat: Category;
  onEdit?: () => void;
  onArchiveToggle: () => void;
}) {
  const archived = Boolean(cat.archivedAt);
  const [menuOpen, setMenuOpen] = useState(false);

  // Active rows get both Edit + Archive collapsed into one overflow menu.
  // Archived rows only ever had a lone Restore action — keep that path as a
  // single button (nothing to collapse, and Restore isn't destructive).
  const menuActions = onEdit
    ? [
        { label: "Edit", onPress: onEdit },
        { label: "Archive", variant: "danger" as const, onPress: onArchiveToggle },
      ]
    : [];

  return (
    <View
      className="flex-row items-center gap-3 border-b border-border px-4 py-2"
      style={{ minHeight: MIN_TOUCH_TARGET + 12, opacity: archived ? 0.6 : 1, backgroundColor: colors.surface }}
    >
      <View
        className="items-center justify-center rounded-xl"
        style={{ width: 36, height: 36, backgroundColor: cat.color ? `${cat.color}18` : colors.muted }}
      >
        <Text className="text-base">{cat.icon ?? "📊"}</Text>
      </View>
      <View className="flex-1">
        <Text
          className={`font-sans text-base font-medium text-foreground ${archived ? "line-through" : ""}`}
          numberOfLines={1}
        >
          {cat.name}
        </Text>
        <Text className="font-sans text-xs text-muted-foreground">
          {kindLabel(cat.kind, cat.isIncome)}
          {cat.flowRole
            ? ` · ${FLOW_ROLE_OPTIONS.find((o) => o.value === cat.flowRole)?.label ?? cat.flowRole}`
            : ""}
        </Text>
      </View>
      {cat.color ? (
        <View style={{ width: 14, height: 14, borderRadius: 7, backgroundColor: cat.color }} />
      ) : null}
      {onEdit ? (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`More actions for ${cat.name}`}
            onPress={() => setMenuOpen(true)}
            className="items-center justify-center active:opacity-70"
            style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET }}
          >
            <Text className="font-sans text-lg font-semibold text-muted-foreground">⋯</Text>
          </Pressable>
          <ActionSheet
            isOpen={menuOpen}
            onClose={() => setMenuOpen(false)}
            actions={menuActions}
          />
        </>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Restore ${cat.name}`}
          onPress={onArchiveToggle}
          className="items-center justify-center active:opacity-70"
          style={{ minHeight: MIN_TOUCH_TARGET, minWidth: MIN_TOUCH_TARGET }}
        >
          <Text className="font-sans text-sm font-semibold" style={{ color: colors.primary }}>
            Restore
          </Text>
        </Pressable>
      )}
    </View>
  );
}

export default function CategoriesSettingsScreen() {
  const toast = useToast();
  const bm = useBudgetMethod();
  const [formOpen, setFormOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(DEFAULT_FORM);
  const [showArchived, setShowArchived] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<Category | null>(null);

  const categoriesQuery = useQuery({
    queryKey: queryKeys.categoriesAll,
    queryFn: api.categories.listAll,
    staleTime: 5 * 60 * 1000,
  });
  const all = useMemo(() => categoriesQuery.data?.categories ?? [], [categoriesQuery.data]);
  const active = useMemo(() => all.filter((c) => !c.archivedAt), [all]);
  const archived = useMemo(() => all.filter((c) => c.archivedAt), [all]);

  const invalidate = () => {
    // categoriesAll shares the ["categories"] prefix, so one call covers both.
    void queryClient.invalidateQueries({ queryKey: queryKeys.categories });
    void queryClient.invalidateQueries({ queryKey: queryKeys.budget.all });
    void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
  };

  const save = useMutation({
    mutationFn: async () => {
      const payload = {
        name: form.name.trim(),
        icon: form.icon,
        color: form.color,
        kind: form.kind,
        flowRole: form.kind === "transfer" ? form.flowRole : null,
      };
      if (editId) {
        await api.categories.update(editId, payload);
      } else {
        // POST only accepts the user-pickable kinds; system kinds never reach
        // here for a NEW category.
        await api.categories.create({
          ...payload,
          kind: payload.kind === "reward" ? undefined : payload.kind,
        });
      }
    },
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setFormOpen(false);
      setEditId(null);
      invalidate();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const archive = useMutation({
    mutationFn: ({ id, archived: flag }: { id: string; archived: boolean }) =>
      api.categories.update(id, { archived: flag }),
    onSuccess: (_d, vars) => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      toast.show({
        message: vars.archived ? "Category archived" : "Category restored",
        variant: "success",
      });
      invalidate();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const startNew = () => {
    setEditId(null);
    setForm(DEFAULT_FORM);
    setFormOpen(true);
  };
  const startEdit = (cat: Category) => {
    setEditId(cat.id);
    setForm(formFromCategory(cat));
    setFormOpen(true);
  };

  const systemKind = form.kind === "interest" || form.kind === "reward";

  return (
    <Screen>
      <Header title="Categories" />
      {categoriesQuery.isLoading ? (
        <View>
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <TransactionRowSkeleton key={i} delay={i * 80} />
          ))}
        </View>
      ) : categoriesQuery.isError ? (
        <ErrorState onRetry={() => void categoriesQuery.refetch()} />
      ) : (
        <ScrollView contentContainerStyle={{ paddingBottom: 96 }}>
          {/* PYF explainer (web parity): the method has no categories — this
              manager still powers analytics/taxes/reports, never the budget. */}
          {bm.method === "pay_yourself_first" && bm.isSetupComplete ? (
            <View className="mx-4 mt-2 rounded-2xl bg-muted px-4 py-3">
              <Text className="font-sans text-sm text-muted-foreground">
                Your Pay Yourself First budget doesn&apos;t use categories — savings come out
                first, the rest is yours to spend. Categories here still power analytics,
                taxes, and reports.
              </Text>
            </View>
          ) : null}
          <SectionLabel topClassName="mt-2">Active ({active.length})</SectionLabel>
          {active.map((cat) => (
            <CategoryRow
              key={cat.id}
              cat={cat}
              onEdit={() => startEdit(cat)}
              onArchiveToggle={() => setArchiveTarget(cat)}
            />
          ))}

          {archived.length > 0 ? (
            <>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: showArchived }}
                onPress={() => setShowArchived((v) => !v)}
                className="flex-row items-center justify-between px-4 active:opacity-70"
                style={{ minHeight: MIN_TOUCH_TARGET }}
              >
                <Text className="font-sans text-xs font-semibold uppercase text-muted-foreground">
                  Archived ({archived.length})
                </Text>
                <Text className="font-sans text-sm text-muted-foreground">
                  {showArchived ? "▴" : "▾"}
                </Text>
              </Pressable>
              {showArchived
                ? archived.map((cat) => (
                    <CategoryRow
                      key={cat.id}
                      cat={cat}
                      onArchiveToggle={() => archive.mutate({ id: cat.id, archived: false })}
                    />
                  ))
                : null}
            </>
          ) : null}
        </ScrollView>
      )}

      <View className="absolute bottom-3 left-4 right-4">
        <Button onPress={startNew}>Add Category</Button>
      </View>

      {/* Add / edit sheet */}
      <BottomSheet isOpen={formOpen} onClose={() => setFormOpen(false)} snapPoints={[0.75, 0.95]}>
        <ScrollView className="flex-1 px-4" keyboardShouldPersistTaps="handled">
          <Text className="mb-3 font-sans text-lg font-semibold text-foreground">
            {editId ? "Edit category" : "New category"}
          </Text>
          <Input
            label="Name"
            value={form.name}
            onChangeText={(name) => setForm((f) => ({ ...f, name }))}
            placeholder="e.g. Groceries"
            maxLength={50}
            autoCapitalize="sentences"
            returnKeyType="done"
          />

          <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">Type</Text>
          <View className="flex-row flex-wrap gap-2">
            {KIND_OPTIONS.map(({ value, label }) => (
              <SelectChip
                key={value}
                label={label}
                active={form.kind === value}
                // Switching away from transfer clears any wealth-building role
                // so we never leave a saving/investing tag on a non-transfer row.
                onPress={() =>
                  setForm((f) => ({ ...f, kind: value, flowRole: value === "transfer" ? f.flowRole : null }))
                }
              />
            ))}
          </View>
          {systemKind ? (
            <Text className="mt-1 font-sans text-xs text-muted-foreground">
              System type ({kindLabel(form.kind, false)}) — pick a type above to change it.
            </Text>
          ) : null}

          {form.kind === "transfer" ? (
            <>
              <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">
                Counts toward (optional)
              </Text>
              <View className="flex-row flex-wrap gap-2">
                {FLOW_ROLE_OPTIONS.map(({ value, label }) => (
                  <SelectChip
                    key={label}
                    label={label}
                    active={form.flowRole === value}
                    onPress={() => setForm((f) => ({ ...f, flowRole: value }))}
                  />
                ))}
              </View>
              <Text className="mt-1 font-sans text-xs text-muted-foreground">
                Transfers (savings moves, card payments, brokerage contributions) are left out of
                spending and your savings rate.
              </Text>
            </>
          ) : null}

          <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">Icon</Text>
          <View className="flex-row flex-wrap">
            {PRESET_ICONS.map((emoji) => (
              <Pressable
                key={emoji}
                accessibilityRole="button"
                accessibilityLabel={`Icon ${emoji}`}
                onPress={() => setForm((f) => ({ ...f, icon: emoji }))}
                className="items-center justify-center rounded-xl"
                style={{
                  width: MIN_TOUCH_TARGET,
                  height: MIN_TOUCH_TARGET,
                  backgroundColor: form.icon === emoji ? colors.muted : "transparent",
                  borderWidth: form.icon === emoji ? 1 : 0,
                  borderColor: colors.primary,
                }}
              >
                <Text className="text-xl">{emoji}</Text>
              </Pressable>
            ))}
          </View>

          <Text className="mb-1 mt-4 font-sans text-sm font-medium text-foreground">Color</Text>
          <View className="flex-row flex-wrap">
            {PRESET_COLORS.map((color) => (
              <Pressable
                key={color}
                accessibilityRole="button"
                accessibilityLabel={`Color ${color}`}
                accessibilityState={{ selected: form.color === color }}
                onPress={() => setForm((f) => ({ ...f, color }))}
                className="items-center justify-center"
                style={{ width: MIN_TOUCH_TARGET, height: MIN_TOUCH_TARGET }}
              >
                <View
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 14,
                    backgroundColor: color,
                    borderWidth: form.color === color ? 3 : 0,
                    borderColor: colors.foreground,
                  }}
                />
              </Pressable>
            ))}
          </View>

          <View className="mt-5 pb-8">
            <Button
              onPress={() => save.mutate()}
              loading={save.isPending}
              disabled={form.name.trim().length === 0}
            >
              {editId ? "Save changes" : "Add category"}
            </Button>
          </View>
        </ScrollView>
      </BottomSheet>

      {/* Archive confirmation — references from transactions/budgets are
          preserved (archival, not deletion) */}
      <ActionSheet
        isOpen={archiveTarget !== null}
        onClose={() => setArchiveTarget(null)}
        title={
          archiveTarget
            ? `Archive "${archiveTarget.name}"? Its transactions keep their history and you can restore it anytime.`
            : undefined
        }
        actions={[
          {
            label: "Archive Category",
            variant: "danger",
            onPress: () => {
              if (archiveTarget) archive.mutate({ id: archiveTarget.id, archived: true });
              setArchiveTarget(null);
            },
          },
        ]}
      />
    </Screen>
  );
}
