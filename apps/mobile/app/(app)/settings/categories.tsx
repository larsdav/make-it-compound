/**
 * Categories editor. Reads /api/categories, lets the user toggle
 * archive (soft-delete) and add new ones. Rename/recolor lives behind
 * a detail screen — for v1 the list view is enough.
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
import { useCategories } from "@/hooks/useCategories";
import { qk } from "@/api/queryClient";
import { successHaptic } from "@/util/haptics";

export default function CategoriesScreen() {
  const qc    = useQueryClient();
  const query = useCategories();

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName]           = useState("");
  const [income, setIncome]       = useState(false);

  const createMut = useMutation({
    mutationFn: () => createCategory({ name: name.trim(), isIncome: income }),
    onSuccess: () => {
      successHaptic();
      toast.success("Category added");
      qc.invalidateQueries({ queryKey: qk.categories });
      setCreateOpen(false);
      setName("");
      setIncome(false);
    },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't add"),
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

  const items = query.data ?? [];
  const active   = items.filter((c) => !c.archivedAt);
  const archived = items.filter((c) =>  c.archivedAt);

  return (
    <ScreenContainer>
      <Stack.Screen
        options={{
          headerShown: true, title: "Categories",
          headerRight: () => (
            <Pressable hitSlop={12} onPress={() => setCreateOpen(true)} testID="categories-add" accessibilityLabel="New category" style={styles.addBtn}>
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
            {active.map((c, idx) => (
              <View key={c.id} style={[styles.row, idx > 0 && styles.divider]}>
                <View style={styles.iconChip}><Text style={styles.icon}>{c.icon ?? "•"}</Text></View>
                <Text style={[typography.body, typography.weightMedium, { color: colors.text.primary, flex: 1 }]} numberOfLines={1}>
                  {c.name}{c.isIncome ? " · Income" : ""}
                </Text>
                <Switch
                  testID={`category-toggle-${c.id}`}
                  value={true}
                  onValueChange={() => toggleMut.mutate({ id: c.id, archived: true })}
                  trackColor={{ false: colors.surface.divider, true: colors.brand.green }}
                />
              </View>
            ))}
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

      <Sheet visible={createOpen} onClose={() => setCreateOpen(false)}>
        <Text style={[typography.h2, { color: colors.text.primary, marginBottom: 12 }]}>New category</Text>
        <Text style={[typography.overline, { color: colors.text.muted, marginBottom: 6 }]}>Name</Text>
        <TextInput
          testID="category-new-name"
          style={styles.input}
          value={name}
          onChangeText={setName}
          placeholder="Groceries"
          placeholderTextColor={colors.text.muted}
          maxLength={50}
        />
        <View style={{ height: 12 }} />
        <View style={[styles.row, { paddingHorizontal: 0 }]}>
          <Text style={[typography.body, { color: colors.text.primary, flex: 1 }]}>Income category</Text>
          <Switch
            testID="category-new-income"
            value={income}
            onValueChange={setIncome}
            trackColor={{ false: colors.surface.divider, true: colors.brand.green }}
          />
        </View>
        <View style={{ height: 16 }} />
        <Button
          label="Create"
          loading={createMut.isPending}
          disabled={name.trim().length === 0}
          onPress={() => createMut.mutate()}
          testID="category-new-create"
        />
      </Sheet>
    </ScreenContainer>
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
});
