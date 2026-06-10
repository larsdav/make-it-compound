import { Text, View } from "react-native";
import { Button } from "./Button";

export interface EmptyStateProps {
  /** Emoji or short glyph rendered large above the title. */
  icon: string;
  title: string;
  body: string;
  action?: { label: string; onPress: () => void };
}

export function EmptyState({ icon, title, body, action }: EmptyStateProps) {
  return (
    <View className="flex-1 items-center justify-center px-8 py-12">
      <Text className="mb-4 text-5xl">{icon}</Text>
      <Text className="mb-2 text-center font-sans text-lg font-semibold text-foreground">
        {title}
      </Text>
      <Text className="mb-6 text-center font-sans text-sm text-muted-foreground">{body}</Text>
      {action ? (
        <Button variant="primary" size="md" onPress={action.onPress}>
          {action.label}
        </Button>
      ) : null}
    </View>
  );
}
