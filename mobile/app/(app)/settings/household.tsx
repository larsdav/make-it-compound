import { ScrollView, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { formatDate } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { Badge, Card, ErrorState, SkeletonRow } from "@/components/ui";
import { colors } from "@/constants/colors";

export default function HouseholdSettingsScreen() {
  const household = useQuery({
    queryKey: queryKeys.household,
    queryFn: api.household.get,
    staleTime: 15 * 60 * 1000,
  });

  if (household.isLoading) {
    return (
      <Screen>
        <Header title="Household" />
        <View className="pt-2">
          <SkeletonRow />
          <SkeletonRow />
        </View>
      </Screen>
    );
  }
  if (household.isError || !household.data) {
    return (
      <Screen>
        <Header title="Household" />
        <ErrorState onRetry={() => void household.refetch()} />
      </Screen>
    );
  }

  const { members, pendingInvites } = household.data;

  return (
    <Screen>
      <Header title="Household" />
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
        <Card>
          {members.map((m, i) => (
            <View
              key={m.userId}
              className={`flex-row items-center gap-3 py-3 ${i > 0 ? "border-t border-border" : ""}`}
            >
              <View
                className="items-center justify-center rounded-full"
                style={{ width: 40, height: 40, backgroundColor: colors.muted }}
              >
                <Text className="font-sans text-base font-semibold text-primary">
                  {(m.fullName ?? m.email)[0]?.toUpperCase() ?? "?"}
                </Text>
              </View>
              <View className="flex-1">
                <Text className="font-sans text-base font-medium text-foreground" numberOfLines={1}>
                  {m.fullName ?? m.email}
                </Text>
                <Text className="font-sans text-xs text-muted-foreground">
                  Joined {formatDate(m.joinedAt)}
                </Text>
              </View>
              {m.isOwner ? <Badge label="Owner" variant="info" /> : null}
            </View>
          ))}
        </Card>

        {pendingInvites.length > 0 ? (
          <Card style={{ marginTop: 12 }}>
            <Text className="mb-2 font-sans text-sm font-semibold text-foreground">
              Pending invites
            </Text>
            {pendingInvites.map((inv) => (
              <Text key={inv.email} className="py-1 font-sans text-sm text-muted-foreground">
                {inv.email} · sent {formatDate(inv.sentAt)}
              </Text>
            ))}
          </Card>
        ) : null}

        <Text className="mt-4 font-sans text-xs text-muted-foreground">
          Invite household members from the web app — both of you see shared budgets, categories,
          and accounts.
        </Text>
      </ScrollView>
    </Screen>
  );
}
