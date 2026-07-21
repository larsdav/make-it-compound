import { View } from "react-native";
import { Card } from "../../ui/Card";
import { Skeleton } from "../../ui/Skeleton";
import { SkeletonScreen } from "../SkeletonScreen";

const STAGGER = 80;

/**
 * Wireframe of the HSA vault screen (mobile mirror of the web
 * components/skeletons/screens/HsaVaultSkeleton.tsx): the headline stat
 * band (3 tiles + a context line), then ~5 claim rows (provider + service
 * date on the left, amount on the right).
 */
export function HsaVaultSkeleton() {
  return (
    <SkeletonScreen label="Loading HSA vault">
      <View style={{ paddingHorizontal: 16, paddingTop: 8, gap: 12 }}>
        <Card>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16 }}>
            {[0, 1, 2].map((i) => (
              <View key={i} style={{ minWidth: 90, gap: 6 }}>
                <Skeleton width={80} height={10} borderRadius={4} delay={i * STAGGER} />
                <Skeleton width={64} height={22} borderRadius={4} delay={i * STAGGER} />
              </View>
            ))}
          </View>
          <View style={{ marginTop: 12 }}>
            <Skeleton width="90%" height={10} borderRadius={4} />
          </View>
        </Card>

        <View style={{ gap: 8 }}>
          {[0, 1, 2, 3, 4].map((i) => (
            <Card key={i} style={{ minHeight: 64, flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <View style={{ gap: 6 }}>
                <Skeleton width={140} height={14} borderRadius={4} delay={i * STAGGER} />
                <Skeleton width={100} height={10} borderRadius={4} delay={i * STAGGER} />
              </View>
              <Skeleton width={56} height={16} borderRadius={4} delay={i * STAGGER} />
            </Card>
          ))}
        </View>
      </View>
    </SkeletonScreen>
  );
}
