import { Text, View } from "react-native";
import { Button } from "./Button";
import { useNetwork } from "../../hooks/useNetwork";

export interface ErrorStateProps {
  title?: string;
  body?: string;
  onRetry?: () => void;
  /** The query/mutation error. When it's a connection failure (fetch throws
   *  TypeError) — or the device is offline — the copy switches to the
   *  network variant instead of the generic one. Explicit title/body props
   *  always win. */
  error?: unknown;
}

export function ErrorState({ title, body, onRetry, error }: ErrorStateProps) {
  const { isOffline } = useNetwork();
  const isNetworkProblem = isOffline || error instanceof TypeError;

  const resolvedTitle =
    title ?? (isNetworkProblem ? "Can't reach Compound" : "Something went wrong");
  const resolvedBody =
    body ??
    (isNetworkProblem
      ? "Check your connection and try again."
      : "Pull down to refresh or tap retry.");

  return (
    <View className="flex-1 items-center justify-center px-8 py-12">
      <Text className="mb-2 text-center font-sans text-lg font-semibold text-foreground">
        {resolvedTitle}
      </Text>
      <Text className="mb-6 text-center font-sans text-sm text-muted-foreground">
        {resolvedBody}
      </Text>
      {onRetry ? (
        <Button variant="secondary" size="md" onPress={onRetry}>
          Retry
        </Button>
      ) : null}
    </View>
  );
}
