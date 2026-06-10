import { useEffect, useMemo, useState } from "react";
import { RefreshControl, Text, View } from "react-native";
import { FlashList } from "@shopify/flash-list";
import { useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { Screen } from "@/components/layout/Screen";
import {
  ClientCard,
  EmptyState,
  ErrorState,
  Input,
  Skeleton,
} from "@/components/ui";
import { colors } from "@/constants/colors";

/**
 * Full client list — expanded ClientCard rows (plan tier + connected-since).
 * GET /api/coach/clients returns the whole roster in one page today
 * (`nextCursor` is reserved); the list renders it all, so there is no
 * fetchNextPage wiring until the server starts paginating.
 */
export default function ClientsScreen() {
  const router = useRouter();
  const [searchText, setSearchText] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchText.trim().toLowerCase()), 200);
    return () => clearTimeout(t);
  }, [searchText]);

  const clients = useQuery({
    queryKey: queryKeys.coach.clients.all,
    queryFn: api.coach.getClients,
    staleTime: 5 * 60 * 1000,
  });

  const visible = useMemo(() => {
    const all = clients.data?.clients ?? [];
    const sorted = [...all].sort((a, b) =>
      (a.fullName ?? "").localeCompare(b.fullName ?? ""),
    );
    return debouncedSearch
      ? sorted.filter((c) => (c.fullName ?? "").toLowerCase().includes(debouncedSearch))
      : sorted;
  }, [clients.data, debouncedSearch]);

  return (
    <Screen>
      <Text className="px-4 py-2 font-sans text-xl font-bold text-foreground">Clients</Text>
      <View className="mb-2 px-4">
        <Input
          value={searchText}
          onChangeText={setSearchText}
          placeholder="🔍  Search clients"
          inputMode="search"
          autoCorrect={false}
          returnKeyType="search"
        />
      </View>

      {clients.isLoading ? (
        <View className="gap-3 px-4">
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} width="100%" height={92} borderRadius={16} />
          ))}
        </View>
      ) : clients.isError ? (
        <ErrorState onRetry={() => void clients.refetch()} />
      ) : (
        <FlashList
          data={visible}
          keyExtractor={(c) => c.clientId}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}
          refreshControl={
            <RefreshControl
              refreshing={clients.isRefetching}
              onRefresh={() => void clients.refetch()}
              tintColor={colors.primary}
            />
          }
          ListEmptyComponent={
            debouncedSearch ? (
              <EmptyState
                icon="🔍"
                title={`No clients match "${searchText.trim()}"`}
                body="Try a different name."
                action={{ label: "Clear search", onPress: () => setSearchText("") }}
              />
            ) : (
              <EmptyState
                icon="👥"
                title="You haven't connected with any clients yet"
                body="Send an invitation from the dashboard and your clients appear here."
                action={{ label: "Invite a client", onPress: () => router.push("/(coach)") }}
              />
            )
          }
          renderItem={({ item }) => (
            <ClientCard
              client={item}
              variant="expanded"
              onPress={() => router.push(`/(coach)/clients/${item.clientId}`)}
            />
          )}
        />
      )}
    </Screen>
  );
}
