import { Text, View } from "react-native";

export type BadgeVariant = "default" | "success" | "warning" | "danger" | "info";

export interface BadgeProps {
  label: string;
  variant?: BadgeVariant;
  size?: "sm" | "md";
}

const CONTAINER: Record<BadgeVariant, string> = {
  default: "bg-muted",
  success: "bg-muted",
  warning: "bg-amber-100",
  danger: "bg-red-100",
  info: "bg-brand-green-light",
};

const LABEL: Record<BadgeVariant, string> = {
  default: "text-muted-foreground",
  success: "text-primary",
  warning: "text-warning",
  danger: "text-danger",
  info: "text-primary",
};

export function Badge({ label, variant = "default", size = "sm" }: BadgeProps) {
  return (
    <View className={`self-start rounded-full ${CONTAINER[variant]} ${size === "sm" ? "px-2 py-0.5" : "px-3 py-1"}`}>
      <Text className={`font-sans font-medium ${LABEL[variant]} ${size === "sm" ? "text-xs" : "text-sm"}`}>
        {label}
      </Text>
    </View>
  );
}
