/**
 * Category picker sheet. Used by the transaction detail screen and the
 * bulk-categorize action. Fetches categories with React Query (cached
 * for 5 min so opening the sheet feels instant after the first time).
 */

import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { Sheet } from "./Sheet";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { useCategories } from "@/hooks/useCategories";
import type { Category } from "@/api/types";

interface Props {
  visible:  boolean;
  onClose:  () => void;
  onSelect: (categoryId: string | null) => void;
  /** Show an "Uncategorize" option that selects null. Defaults to true. */
  allowNone?: boolean;
  selectedId?: string | null;
  testID?: string;
}

export function CategorySheet({ visible, onClose, onSelect, allowNone = true, selectedId, testID }: Props) {
  const { data: categories, isLoading } = useCategories();

  return (
    <Sheet visible={visible} onClose={onClose} testID={testID}>
      <Text style={[typography.h2, styles.title]}>Choose category</Text>
      {isLoading ? (
        <View style={styles.loading}><ActivityIndicator color={colors.brand.green} /></View>
      ) : (
        <FlatList
          data={(categories ?? []).filter((c) => !c.archivedAt)}
          keyExtractor={(c) => c.id}
          ListHeaderComponent={allowNone ? (
            <Row
              label="Uncategorized"
              icon="•"
              selected={selectedId === null}
              onPress={() => { onSelect(null); onClose(); }}
              testID="category-none"
            />
          ) : null}
          ItemSeparatorComponent={() => <View style={styles.sep} />}
          renderItem={({ item }) => (
            <Row
              label={item.name}
              icon={item.icon ?? "▸"}
              selected={selectedId === item.id}
              onPress={() => { onSelect(item.id); onClose(); }}
              testID={`category-${item.id}`}
            />
          )}
        />
      )}
    </Sheet>
  );
}

function Row({ label, icon, selected, onPress, testID }: {
  label: string; icon: string; selected: boolean; onPress: () => void; testID?: string;
}) {
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      accessibilityRole="button"
      accessibilityState={{ selected }}
    >
      <Text style={styles.icon}>{icon}</Text>
      <Text style={[typography.body, styles.label, selected && styles.selected]}>{label}</Text>
      {selected ? <Text style={styles.check}>✓</Text> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  title:   { color: colors.brand.green, marginBottom: 12 },
  loading: { padding: 24, alignItems: "center" },
  row:     { paddingHorizontal: 8, paddingVertical: 14, flexDirection: "row", alignItems: "center", gap: 12 },
  pressed: { backgroundColor: colors.brand.greenLight, borderRadius: 8 },
  sep:     { height: 1, backgroundColor: colors.surface.divider, marginLeft: 36 },
  icon:    { fontSize: 20, color: colors.brand.green, width: 24, textAlign: "center" },
  label:   { color: colors.text.primary, flex: 1 },
  selected:{ color: colors.brand.green, fontWeight: "600" },
  check:   { fontSize: 20, color: colors.brand.green },
});

export type { Category };
