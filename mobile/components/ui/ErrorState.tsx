import { Text, View } from "react-native";
import { Button } from "./Button";

export interface ErrorStateProps {
  title?: string;
  body?: string;
  onRetry?: () => void;
}

export function ErrorState({
  title = "Something went wrong",
  body = "Pull down to refresh or tap retry.",
  onRetry,
}: ErrorStateProps) {
  return (
    <View className="flex-1 items-center justify-center px-8 py-12">
      <Text className="mb-2 text-center font-sans text-lg font-semibold text-foreground">
        {title}
      </Text>
      <Text className="mb-6 text-center font-sans text-sm text-muted-foreground">{body}</Text>
      {onRetry ? (
        <Button variant="secondary" size="md" onPress={onRetry}>
          Retry
        </Button>
      ) : null}
    </View>
  );
}
