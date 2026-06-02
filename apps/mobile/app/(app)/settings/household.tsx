/**
 * Household members. Invite by email; remove existing members.
 */

import { useState } from "react";
import { Alert, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { Stack } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { Card } from "@/components/Card";
import { Button } from "@/components/Button";
import { ListRow } from "@/components/ListRow";
import { ErrorView } from "@/components/ErrorView";
import { SkeletonList } from "@/components/Skeleton";
import { EmptyState } from "@/components/EmptyState";
import { toast } from "@/components/Toast";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { fontFamily } from "@/theme/fonts";
import { getHousehold, inviteToHousehold, removeHouseholdMember } from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import { formatRelativeTime } from "@/util/format";
import { successHaptic } from "@/util/haptics";

export default function HouseholdScreen() {
  const qc    = useQueryClient();
  const query = useQuery({ queryKey: qk.household, queryFn: getHousehold });

  const [email,  setEmail]  = useState("");

  const inviteMut = useMutation({
    mutationFn: () => inviteToHousehold(email.trim().toLowerCase()),
    onSuccess: () => {
      successHaptic();
      toast.success("Invite sent");
      setEmail("");
      qc.invalidateQueries({ queryKey: qk.household });
    },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't invite"),
  });

  const removeMut = useMutation({
    mutationFn: (userId: string) => removeHouseholdMember(userId),
    onSuccess: () => {
      toast.success("Member removed");
      qc.invalidateQueries({ queryKey: qk.household });
    },
    onError: (e: Error) => toast.error(e.message ?? "Couldn't remove"),
  });

  if (query.isError) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Household" }} />
        <View style={{ padding: 16 }}>
          <ErrorView message={query.error?.message ?? "Couldn't load"} onRetry={() => query.refetch()} />
        </View>
      </ScreenContainer>
    );
  }

  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: true, title: "Household" }} />
      <ScrollView contentContainerStyle={styles.content}>
        <Card style={styles.intro}>
          <Text style={[typography.body, { color: colors.text.secondary }]}>
            Household members share accounts, budgets, goals, and recurring categorization.
            Each member keeps their own login.
          </Text>
        </Card>

        {query.isLoading ? (
          <SkeletonList rows={3} />
        ) : (query.data?.members.length ?? 0) === 0 && (query.data?.pendingInvites.length ?? 0) === 0 ? (
          <EmptyState
            icon="people-outline"
            title="Just you, for now"
            body="Invite a partner to share budgets and goals. They'll get an email with a sign-up link."
          />
        ) : (
          <Card>
            {(query.data?.members ?? []).map((m, idx) => (
              <ListRow
                key={m.userId}
                title={m.fullName ?? m.email}
                subtitle={`${m.email} · joined ${formatRelativeTime(m.joinedAt)}${m.isOwner ? " · Owner" : ""}`}
                divider={idx > 0}
                onPress={m.isOwner ? undefined : () => Alert.alert(
                  "Remove this member?",
                  "They'll lose access to shared accounts and budgets.",
                  [
                    { text: "Cancel", style: "cancel" },
                    { text: "Remove", style: "destructive", onPress: () => removeMut.mutate(m.userId) },
                  ],
                )}
                right={m.isOwner ? <View style={styles.ownerPill}><Text style={styles.ownerText}>YOU</Text></View> : undefined}
                testID={`household-member-${m.userId}`}
              />
            ))}
            {(query.data?.pendingInvites ?? []).map((inv, i) => (
              <ListRow
                key={inv.email}
                title={inv.email}
                subtitle={`Pending · sent ${formatRelativeTime(inv.sentAt)}`}
                divider={i >= 0 || (query.data?.members.length ?? 0) > 0}
              />
            ))}
          </Card>
        )}

        <Card style={styles.inviteCard}>
          <Text style={[typography.bodyEmphasised, { color: colors.text.primary, marginBottom: 8 }]}>Invite a member</Text>
          <TextInput
            testID="household-invite-email"
            style={styles.input}
            value={email}
            onChangeText={setEmail}
            placeholder="partner@example.com"
            placeholderTextColor={colors.text.muted}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
          />
          <View style={{ height: 12 }} />
          <Button
            label="Send invite"
            loading={inviteMut.isPending}
            disabled={!validEmail}
            onPress={() => inviteMut.mutate()}
            testID="household-invite-send"
          />
        </Card>
      </ScrollView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  content:    { padding: 16, gap: 16 },
  intro:      { padding: 16 },
  inviteCard: { padding: 16 },
  input: {
    height: 50, paddingHorizontal: 14, borderRadius: 12,
    backgroundColor: colors.surface.subtle, color: colors.text.primary,
    borderWidth: 1, borderColor: colors.surface.border,
    fontSize: 16, fontFamily: fontFamily.regular,
  },
  ownerPill:  { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: colors.brand.green },
  ownerText:  { color: colors.text.inverse, fontSize: 10, fontFamily: fontFamily.bold, overflow: "hidden" },
});
