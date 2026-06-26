import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { US_STATES } from "@/lib/us-states";
import { BottomSheet } from "./BottomSheet";
import { Input } from "./Input";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

export interface StatePickerSheetProps {
  isOpen: boolean;
  onClose: () => void;
  onSelect: (code: string) => void;
  /** Currently selected 2-letter state code. */
  selectedCode?: string | null;
}

/**
 * Searchable US state picker in a bottom sheet. Stores the 2-letter USPS
 * abbreviation — required by RentCast (free text like "California" silently
 * fails their AVM estimate). Mirrors the web StateSelect component.
 */
export function StatePickerSheet({ isOpen, onClose, onSelect, selectedCode }: StatePickerSheetProps) {
  const [search, setSearch] = useState("");

  const states = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return US_STATES;
    return US_STATES.filter(
      (s) => s.name.toLowerCase().includes(q) || s.code.toLowerCase().includes(q),
    );
  }, [search]);

  function handleSelect(code: string) {
    setSearch("");
    onSelect(code);
    onClose();
  }

  function handleClose() {
    setSearch("");
    onClose();
  }

  return (
    <BottomSheet isOpen={isOpen} onClose={handleClose} snapPoints={[0.6, 0.9]}>
      <View className="flex-1 px-4">
        <Text className="mb-2 font-sans text-lg font-semibold text-foreground">Select a state</Text>
        <View className="relative mb-2">
          <Input
            value={search}
            onChangeText={setSearch}
            placeholder="Search states"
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
        <View className="flex-1">
          <FlashList
            data={states}
            keyExtractor={(s) => s.code}
            keyboardShouldPersistTaps="handled"
            renderItem={({ item }) => (
              <Pressable
                accessibilityRole="button"
                onPress={() => handleSelect(item.code)}
                className="flex-row items-center gap-3 border-b border-border active:bg-muted"
                style={{ minHeight: MIN_TOUCH_TARGET + 4 }}
              >
                <Text
                  className="w-8 font-sans text-sm font-semibold"
                  style={{ color: colors.primary }}
                >
                  {item.code}
                </Text>
                <Text className="flex-1 font-sans text-base text-foreground">{item.name}</Text>
                {selectedCode === item.code ? (
                  <Text style={{ color: colors.primary }}>✓</Text>
                ) : null}
              </Pressable>
            )}
            ListEmptyComponent={
              <Text className="py-6 text-center font-sans text-sm text-muted-foreground">
                No states match &quot;{search}&quot;
              </Text>
            }
          />
        </View>
      </View>
    </BottomSheet>
  );
}
