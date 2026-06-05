/**
 * Categories editor. Reads /api/categories, lets the user add, edit
 * (name / type / wealth-building role) and archive (soft-delete) categories.
 *
 * Type (Expense / Income / Transfer) maps to the server `kind`. When a
 * category is a Transfer, an optional "Counts toward" role (Savings /
 * Investing / Debt paydown → `flow_role`) tags it for the wealth-building
 * rollup. Mirrors the web CategoriesManager so the two clients stay in sync
 * (CLAUDE.md web↔mobile parity); the server forces kind='transfer' whenever a
 * flow_role is set (lib/categories/flow-role).
 */

import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { Stack } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { Button } from "@/components/Button";
import { ErrorView } from "@/components/ErrorView";
import { SkeletonList } from "@/components/Skeleton";
import { Sheet } from "@/components/Sheet";
import { toast } from "@/components/Toast";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { fontFamily } from "@/theme/fonts";
import { createCategory, updateCategory } from "@/api/endpoints";
import type { Category, FlowRole } from "@/api/types";
import { useCategories } from "@/hooks/useCategories";
import { qk } from "@/api/queryClient";
import { successHaptic } from "@/util/haptics";

type CatType = "expense" | "income" | "transfer";

const TYPE_OPTIONS: { value: CatType; label: string }[] = [
  { value: "expense",  label: "Expense" },
  { value: "income",   label: "Income" },
  { value: "transfer", label: "Transfer" },
];

const FLOW_ROLE_OPTIONS: { value: FlowRole | ""; label: string }[] = [
  { value: "",             label: "None" },
  { value: "saving",       label: "Savings" },
  { value: "investing",    label: "Investing" },
  { value: "debt_paydown", label: "Debt paydown" },
];

const FLOW_ROLE_LABEL: Record<FlowRole, string> = {
  saving:       "Savings",
  investing:    "Investing",
  debt_paydown: "Debt paydown",
};

/** Map a category row to the editor's Type. Income falls out of isIncome for
 *  legacy rows predating the explicit kind column; interest/reward are
 *  system-managed and shown as Expense in the (disabled) toggle. */
function typeFromCategory(c: Category): CatType {
  if (c.kind === "income" || c.kind === "transfer") return c.kind;
  return c.isIncome ? "income" : "expense";
}

function roleFromCategory(c: Category): FlowRole | null {
  return c.flowRole === "saving" || c.flowRole === "investing" || c.flowRole === "debt_paydown"
    ? c.flowRole
    : null;
}

interface FormState {
  name:     string;
  type:     CatType;
  flowRole: FlowRole | null;
}

const EMPTY_FORM: FormState = { name: "", type: "expense", flowRole: null };

export default function CategoriesScreen() {
  const qc    = useQueryClient();
  const query = useCategories();

  // `editing` is null for the "new" sheet, a Category for the edit sheet.
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing]     = useState<Category | null>(null);
  const [form, setForm]           = useState<FormState>(EMPTY_FORM);

  function openNew() {
    setEditing(null);
    setForm(EMPTY_FORM);
    setSheetOpen(true);
  }

  function openEdit(c: Category) {
    setEditing(c);
    setForm({ name: c.name, type: typeFromCategory(c), flowRole: roleFromCategory(c) });
    setSheetOpen(true);
  }

  function closeSheet() {
    setSheetOpen(false);
    setEditing(null);
    setForm(EMPTY_FORM);
  }

  const saveMut = useMutation({
    mutationFn: () => {
      const name = form.name.trim();
      // Only a Transfer can carry a wealth-building role; the picker is hidden
      // otherwise and we never send a stale role on a non-transfer.
      const flowRole = form.type === "transfer" ? form.flowRole : null;
      if (editing) {
        return updateCategory(editing.id, {
          name,
          isIncome: form.type === "income",
          flowRole,
        });
      }
      return createCategory({
        name,
        kind:     form.type,
        isIncome: form.type === "income",
        flowRole,
      });
    },
    onSuccess: () => {
      successHaptic();
      toast.success(editing ? "Category updated" : "Category added");
      qc.invalidateQueries({ queryKey: qk.categories });
      // A flow_role change shifts the dashboard wealth-building rollup.
      qc.invalidateQueries({ queryKey: qk.wealthBuilding });
      closeSheet();
    },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't save"),
  });

  const toggleMut = useMutation({
    mutationFn: ({ id, archived }: { id: string; archived: boolean }) => updateCategory(id, { archived }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.categories });
    },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't update"),
  });

  if (query.isError) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Categories" }} />
        <View style={{ padding: 16 }}>
          <ErrorView message={query.error?.message ?? "Couldn't load"} onRetry={() => query.refetch()} />
        </View>
      </ScreenContainer>
    );
  }

  const items    = query.data ?? [];
  const active   = items.filter((c) => !c.archivedAt);
  const archived = items.filter((c) =>  c.archivedAt);

  return (
    <ScreenContainer>
      <Stack.Screen
        options={{
          headerShown: true, title: "Categories",
          headerRight: () => (
            <Pressable hitSlop={12} onPress={openNew} testID="categories-add" accessibilityLabel="New category" style={styles.addBtn}>
              <Ionicons name="add" size={22} color={colors.text.inverse} />
            </Pressable>
          ),
        }}
      />

      {query.isLoading ? (
        <View style={{ paddingTop: 12 }}><SkeletonList rows={6} /></View>
      ) : (
        <ScrollView contentContainerStyle={styles.content}>
          <Card>
            {active.map((c, idx) => {
              const role = roleFromCategory(c);
              const subtitle = [
                c.isIncome ? "Income" : c.kind === "transfer" ? "Transfer" : null,
                role ? FLOW_ROLE_LABEL[role] : null,
              ].filter(Boolean).join(" · ");
              return (
                <View key={c.id} style={[styles.row, idx > 0 && styles.divider]}>
                  <View style={styles.iconChip}><Text style={styles.icon}>{c.icon ?? "•"}</Text></View>
                  <Pressable
                    onPress={() => openEdit(c)}
                    style={{ flex: 1 }}
                    testID={`category-edit-${c.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={`Edit ${c.name}`}
                  >
                    <Text style={[typography.body, typography.weightMedium, { color: colors.text.primary }]} numberOfLines={1}>
                      {c.name}
                    </Text>
                    {subtitle ? (
                      <Text style={[typography.caption, { color: colors.text.muted }]} numberOfLines={1}>{subtitle}</Text>
                    ) : null}
                  </Pressable>
                  <Switch
                    testID={`category-toggle-${c.id}`}
                    value={true}
                    onValueChange={() => toggleMut.mutate({ id: c.id, archived: true })}
                    trackColor={{ false: colors.surface.divider, true: colors.brand.green }}
                  />
                </View>
              );
            })}
          </Card>

          {archived.length > 0 ? (
            <>
              <Text style={styles.sectionLabel}>Archived</Text>
              <Card>
                {archived.map((c, idx) => (
                  <View key={c.id} style={[styles.row, idx > 0 && styles.divider]}>
                    <View style={[styles.iconChip, { backgroundColor: colors.surface.subtle }]}><Text style={styles.icon}>{c.icon ?? "•"}</Text></View>
                    <Text style={[typography.body, { color: colors.text.muted, flex: 1 }]}>{c.name}</Text>
                    <Switch
                      testID={`category-toggle-${c.id}`}
                      value={false}
                      onValueChange={() => toggleMut.mutate({ id: c.id, archived: false })}
                      trackColor={{ false: colors.surface.divider, true: colors.brand.green }}
                    />
                  </View>
                ))}
              </Card>
            </>
          ) : null}
        </ScrollView>
      )}

      <Sheet visible={sheetOpen} onClose={closeSheet}>
        <Text style={[typography.h2, { color: colors.text.primary, marginBottom: 12 }]}>
          {editing ? "Edit category" : "New category"}
        </Text>

        <Text style={[typography.overline, { color: colors.text.muted, marginBottom: 6 }]}>Name</Text>
        <TextInput
          testID="category-name"
          style={styles.input}
          value={form.name}
          onChangeText={(name) => setForm((f) => ({ ...f, name }))}
          placeholder="Groceries"
          placeholderTextColor={colors.text.muted}
          maxLength={50}
        />

        <View style={{ height: 16 }} />
        <Text style={[typography.overline, { color: colors.text.muted, marginBottom: 6 }]}>Type</Text>
        <View style={styles.pillRow}>
          {TYPE_OPTIONS.map(({ value, label }) => (
            <Pill
              key={value}
              label={label}
              active={form.type === value}
              // Switching away from Transfer clears any wealth-building role so a
              // saving/investing tag never lingers on a non-transfer row.
              onPress={() => setForm((f) => ({ ...f, type: value, flowRole: value === "transfer" ? f.flowRole : null }))}
              testID={`category-type-${value}`}
            />
          ))}
        </View>

        {form.type === "transfer" ? (
          <>
            <View style={{ height: 16 }} />
            <Text style={[typography.overline, { color: colors.text.muted, marginBottom: 6 }]}>Counts toward (optional)</Text>
            <View style={styles.pillRow}>
              {FLOW_ROLE_OPTIONS.map(({ value, label }) => (
                <Pill
                  key={value || "none"}
                  label={label}
                  active={(form.flowRole ?? "") === value}
                  onPress={() => setForm((f) => ({ ...f, flowRole: value || null }))}
                  testID={`category-role-${value || "none"}`}
                />
              ))}
            </View>
            <Text style={[typography.caption, { color: colors.text.muted, marginTop: 8 }]}>
              Transfers (savings moves, card payments, brokerage contributions) are left out of spending and your savings rate.
            </Text>
          </>
        ) : null}

        <View style={{ height: 20 }} />
        <Button
          label={editing ? "Save changes" : "Create"}
          loading={saveMut.isPending}
          disabled={form.name.trim().length === 0}
          onPress={() => saveMut.mutate()}
          testID="category-save"
        />
      </Sheet>
    </ScreenContainer>
  );
}

function Pill({ label, active, onPress, testID }: {
  label: string; active: boolean; onPress: () => void; testID?: string;
}) {
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      style={({ pressed }) => [
        styles.pill,
        active && styles.pillActive,
        pressed && { opacity: 0.7 },
      ]}
    >
      <Text style={[typography.caption, typography.weightMedium, active ? styles.pillTextActive : styles.pillText]}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  addBtn:       { width: 34, height: 34, borderRadius: 17, marginRight: 12, backgroundColor: colors.brand.green, alignItems: "center", justifyContent: "center" },
  content:      { padding: 16, gap: 16 },
  row:          { padding: 12, flexDirection: "row", alignItems: "center", gap: 12 },
  divider:      { borderTopWidth: 1, borderTopColor: colors.surface.divider },
  iconChip:     { width: 36, height: 36, borderRadius: 10, backgroundColor: colors.brand.greenLight, alignItems: "center", justifyContent: "center" },
  icon:         { fontSize: 18, textAlign: "center" },
  sectionLabel: { ...typography.overline, color: colors.text.muted, marginTop: 8 },
  input: {
    height: 50, paddingHorizontal: 14, borderRadius: 12,
    backgroundColor: colors.surface.subtle, color: colors.text.primary,
    borderWidth: 1, borderColor: colors.surface.border,
    fontSize: 16, fontFamily: fontFamily.regular,
  },
  pillRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  pill: {
    paddingHorizontal: 14, paddingVertical: 9, borderRadius: 10,
    borderWidth: 1, borderColor: colors.surface.border, backgroundColor: colors.surface.subtle,
  },
  pillActive:     { backgroundColor: colors.brand.green, borderColor: colors.brand.green },
  pillText:       { color: colors.text.muted },
  pillTextActive: { color: colors.text.inverse },
});
