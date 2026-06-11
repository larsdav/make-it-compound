import { StyleSheet, View } from "react-native";
import { Card } from "../ui/Card";
import { Skeleton, SkeletonBadge } from "../ui/Skeleton";

/**
 * Mirrors NoteCard (components/ui/NoteCard.tsx): date + session-type badge
 * header, three collapsed preview lines (last ~60%). ~112pt tall including
 * the 10pt list margin.
 */
export function SessionNoteCardSkeleton({ delay }: { delay?: number }) {
  return (
    <Card style={styles.card}>
      <View style={styles.header}>
        <Skeleton width={88} height={14} borderRadius={4} delay={delay} />
        <SkeletonBadge delay={delay} />
      </View>
      <View style={styles.body}>
        <Skeleton width="100%" height={14} borderRadius={4} delay={delay} />
        <Skeleton width="90%" height={14} borderRadius={4} delay={delay} />
        <Skeleton width="60%" height={14} borderRadius={4} delay={delay} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { marginBottom: 10 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  body: { marginTop: 8, gap: 6 },
});
