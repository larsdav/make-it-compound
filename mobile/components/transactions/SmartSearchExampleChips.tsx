import { ScrollView } from "react-native";
import { Chip } from "@/components/ui";
import { SMART_SEARCH_EXAMPLES } from "./smart-search";

/**
 * Horizontal row of example smart-search queries. Used both when the search
 * box is focused + empty and inside the smart-results empty state.
 * `keyboardShouldPersistTaps="handled"` matters here: without it, tapping a
 * chip while the search `Input` is focused would blur-and-dismiss before the
 * Pressable's onPress fires.
 */
export function SmartSearchExampleChips({ onSelect }: { onSelect: (query: string) => void }) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingHorizontal: 16, paddingVertical: 6, gap: 8 }}
    >
      {SMART_SEARCH_EXAMPLES.map((example) => (
        <Chip key={example} label={example} selected={false} onPress={() => onSelect(example)} />
      ))}
    </ScrollView>
  );
}
