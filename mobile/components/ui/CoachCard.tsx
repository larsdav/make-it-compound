import { Text, View } from "react-native";
import { Image } from "expo-image";
import type { CoachDirectoryEntry } from "@compound/shared";
import { Card } from "./Card";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { colors } from "../../constants/colors";

export interface CoachCardProps {
  coach: CoachDirectoryEntry;
  onViewProfile: () => void;
}

export function CoachAvatar({
  avatarUrl,
  initials,
  size = 48,
}: {
  avatarUrl: string | null;
  initials: string;
  size?: number;
}) {
  if (avatarUrl) {
    return (
      <Image
        source={{ uri: avatarUrl }}
        style={{ width: size, height: size, borderRadius: size / 2 }}
        contentFit="cover"
        cachePolicy="memory-disk"
        accessibilityLabel="Coach photo"
      />
    );
  }
  return (
    <View
      className="items-center justify-center rounded-full"
      style={{ width: size, height: size, backgroundColor: colors.primary }}
    >
      <Text className="font-sans font-semibold text-white" style={{ fontSize: size / 2.6 }}>
        {initials}
      </Text>
    </View>
  );
}

/** Directory entry: avatar (initials fallback), name, specialty, short bio. */
export function CoachCard({ coach, onViewProfile }: CoachCardProps) {
  const name = `${coach.firstName} ${coach.lastInitial}.`;
  const initials = `${coach.firstName[0] ?? ""}${coach.lastInitial}`.toUpperCase();

  return (
    <Card style={{ marginBottom: 10 }}>
      <View className="flex-row items-center gap-3">
        <CoachAvatar avatarUrl={coach.avatarUrl} initials={initials} />
        <View className="flex-1">
          <Text className="font-sans text-base font-semibold text-foreground">{name}</Text>
          {coach.specialties[0] ? (
            <View className="mt-1">
              <Badge label={coach.specialties[0]} variant="info" />
            </View>
          ) : null}
        </View>
      </View>
      {coach.bio ? (
        <Text className="mt-2 font-sans text-sm text-muted-foreground" numberOfLines={2}>
          {coach.bio}
        </Text>
      ) : null}
      <View className="mt-3">
        <Button variant="secondary" size="sm" onPress={onViewProfile}>
          View profile
        </Button>
      </View>
    </Card>
  );
}
