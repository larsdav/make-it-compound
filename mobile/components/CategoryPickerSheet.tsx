import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { useQuery } from "@tanstack/react-query";
import type { Category } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { BottomSheet, Input } from "@/components/ui";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

export interface CategoryPickerSheetProps {
  isOpen: boolean;
  onClose: () => void;
  onSelect: (category: Category) => void;
  /** Currently assigned category for the checkmark. */
  selectedId?: string | null;
  /** When provided, a leading "No category" row clears the assignment
   *  (used by the receipt item-tag editor; the txn pickers omit it). */
  onClear?: () => void;
}

/** Searchable category list in a bottom sheet — used by the transaction
 *  list's swipe action, the detail screen's category row, and the receipt
 *  item-tag editor. */
export function CategoryPickerSheet({ isOpen, onClose, onSelect, selectedId, onClear }: CategoryPickerSheetProps) {
  const [search, setSearch] = useState("");

  const categoriesQuery = useQuery({
    queryKey: queryKeys.categories,
    queryFn: api.categories.list,
    staleTime: 10 * 60 * 1000,
    enabled: isOpen,
  });

  const categories = useMemo(() => {
    const all = (categoriesQuery.data?.categories ?? []).filter((c) => !c.archivedAt);
    const q = search.trim().toLowerCase();
    return q ? all.filter((c) => c.name.toLowerCase().includes(q)) : all;
  }, [categoriesQuery.data, search]);

  return (
    <BottomSheet isOpen={isOpen} onClose={onClose} snapPoints={[0.6, 0.9]}>
      <View className="flex-1 px-4">
        <Text className="mb-2 font-sans text-lg font-semibold text-foreground">Pick a category</Text>
        <View className="relative">
          <Input
            value={search}
            onChangeText={setSearch}
            placeholder="Search categories"
            inputMode="search"
            autoCorrect={false}
            autoCapitalize="none"
            returnKeyType="search"
            style={search.length > 0 ? { paddingRight: 40 } : undefined}
          />
          {search.length > 0 ? (
            <Pressable
              accessibilityLabel="Clear search"
              accessibilityRole="button"
              onPress={() => setSearch("")}
              className="absolute right-3 top-0 bottom-0 items-center justify-center"
              hitSlop={8}
            >
              <Text className="text-base text-muted-foreground">✕</Text>
            </Pressable>
          ) : null}
        </View>
        <View className="mt-2 flex-1">
          <FlashList
            data={categories}
            keyExtractor={(c) => c.id}
            keyboardShouldPersistTaps="handled"
            ListHeaderComponent={
              onClear && !search.trim() ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="No category"
                  onPress={() => {
                    setSearch("");
                    onClear();
                  }}
                  className="flex-row items-center gap-3 border-b border-border active:bg-muted"
                  style={{ minHeight: MIN_TOUCH_TARGET + 4 }}
                >
                  <View className="items-center justify-center rounded-lg" style={{ width: 32, height: 32 }}>
                    <Text className="text-xl">—</Text>
                  </View>
                  <Text className="flex-1 font-sans text-base text-muted-foreground">No category</Text>
                  {selectedId == null ? <Text style={{ color: colors.primary }}>✓</Text> : null}
                </Pressable>
              ) : null
            }
            renderItem={({ item }) => (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setSearch("");
                  onSelect(item);
                }}
                className="flex-row items-center gap-3 border-b border-border active:bg-muted"
                style={{ minHeight: MIN_TOUCH_TARGET + 4 }}
              >
                <View
                  className="items-center justify-center rounded-lg"
                  style={{
                    width: 32,
                    height: 32,
                    backgroundColor: item.color ? `${item.color}18` : "transparent",
                  }}
                >
                  <Text className="text-xl">{item.icon ?? "📊"}</Text>
                </View>
                <Text className="flex-1 font-sans text-base text-foreground">{item.name}</Text>
                {selectedId === item.id ? (
                  <Text style={{ color: colors.primary }}>✓</Text>
                ) : null}
              </Pressable>
            )}
            ListEmptyComponent={
              <Text className="py-6 text-center font-sans text-sm text-muted-foreground">
                No categories match &quot;{search}&quot;
              </Text>
            }
          />
        </View>
      </View>
    </BottomSheet>
  );
}
