import { StyleSheet, View } from "react-native";
import { Skeleton } from "../../ui/Skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe for form-shaped settings screens (profile, pay schedule, MFA):
 * label + input pairs at the real 48pt input height, with an optional
 * trailing block (avatar card, explainer card) whose height should match
 * the real element.
 */
export function FormSkeleton({
  label = "Loading",
  fields = 2,
  trailingBlockHeight,
}: {
  label?: string;
  fields?: number;
  trailingBlockHeight?: number;
}) {
  return (
    <SkeletonScreen label={label} style={styles.root}>
      {Array.from({ length: fields }, (_, i) => (
        <View key={i} style={styles.field}>
          <Skeleton width={100} height={12} borderRadius={4} delay={i * STAGGER} />
          <Skeleton width="100%" height={48} borderRadius={12} delay={i * STAGGER} />
        </View>
      ))}
      {trailingBlockHeight ? (
        <Skeleton
          width="100%"
          height={trailingBlockHeight}
          borderRadius={16}
          delay={fields * STAGGER}
        />
      ) : null}
    </SkeletonScreen>
  );
}

const styles = StyleSheet.create({
  root: { gap: 16, paddingHorizontal: 16, paddingTop: 16 },
  field: { gap: 6 },
});
