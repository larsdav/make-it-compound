import { View } from "react-native";
import { Skeleton } from "./Skeleton";

/** Pre-shaped to match a transaction list row: icon, two text lines, amount. */
export function SkeletonRow() {
  return (
    <View className="w-full flex-row items-center gap-3 px-4 py-3">
      <Skeleton width={40} height={40} borderRadius={20} />
      <View className="flex-1 gap-2">
        <Skeleton width="70%" height={14} />
        <Skeleton width="40%" height={12} />
      </View>
      <Skeleton width={64} height={16} />
    </View>
  );
}
