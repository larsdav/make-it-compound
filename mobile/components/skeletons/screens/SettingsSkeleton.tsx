import { StyleSheet, View } from "react-native";
import { Card } from "../../ui/Card";
import { Skeleton, SkeletonAvatar } from "../../ui/Skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

function SettingsRowSkeleton({ delay }: { delay?: number }) {
  return (
    <View style={styles.row}>
      <Skeleton width={20} height={20} borderRadius={6} delay={delay} />
      <View style={styles.label}>
        <Skeleton width={120} height={16} borderRadius={4} delay={delay} />
      </View>
      <Skeleton width={10} height={16} borderRadius={4} delay={delay} />
    </View>
  );
}

/**
 * Wireframe of a settings screen: profile header (avatar, name, email),
 * then two groups of 52pt icon + label + chevron rows.
 */
export function SettingsSkeleton({ profileHeader = true }: { profileHeader?: boolean }) {
  return (
    <SkeletonScreen label="Loading settings" style={styles.root}>
      {profileHeader && (
        <View style={styles.profile}>
          <SkeletonAvatar size={64} />
          <Skeleton width={140} height={18} borderRadius={4} />
          <Skeleton width={180} height={12} borderRadius={4} />
        </View>
      )}
      <Skeleton width={80} height={12} borderRadius={4} />
      <Card style={styles.group}>
        {[0, 1, 2].map((i) => (
          <SettingsRowSkeleton key={i} delay={i * STAGGER} />
        ))}
      </Card>
      <Skeleton width={80} height={12} borderRadius={4} />
      <Card style={styles.group}>
        {[3, 4].map((i) => (
          <SettingsRowSkeleton key={i} delay={i * STAGGER} />
        ))}
      </Card>
    </SkeletonScreen>
  );
}

const styles = StyleSheet.create({
  root: { gap: 12, paddingHorizontal: 16, paddingTop: 8 },
  profile: { alignItems: "center", gap: 8, paddingVertical: 12 },
  group: { paddingVertical: 4 },
  row: {
    height: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  label: { flex: 1 },
});
