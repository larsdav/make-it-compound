import { useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useMutation } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api";
import { useAuthStore } from "@/stores/auth";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { Button, Card, Input, useToast } from "@/components/ui";
import { colors } from "@/constants/colors";

const CONFIRM_WORD = "DELETE";

export default function DeleteAccountScreen() {
  const router = useRouter();
  const toast = useToast();
  const signOut = useAuthStore((s) => s.signOut);
  const [confirmText, setConfirmText] = useState("");

  const requestDeletion = useMutation({
    mutationFn: () => api.account.requestDeletion(),
    onSuccess: () => {
      toast.show({
        message: "Deletion scheduled. You can cancel from the web app during the grace period.",
        variant: "info",
      });
      void signOut();
    },
    onError: (err) => {
      // Account deletion is step-up gated server-side (specs/security.md);
      // the mobile client has no step-up cookie flow yet, so route the user
      // to the web settings page when the gate rejects us.
      if (err instanceof ApiError && err.status === 403) {
        toast.show({
          message:
            "For security, finish deleting your account from Settings on makeitcompound.com.",
          variant: "info",
        });
        router.back();
        return;
      }
      toast.show({ message: messageForError(err), variant: "error" });
    },
  });

  return (
    <Screen keyboardAware>
      <Header title="Delete account" />
      <ScrollView contentContainerStyle={{ padding: 16 }} keyboardShouldPersistTaps="handled">
        <Card style={{ borderWidth: 1, borderColor: colors.danger }}>
          <Text className="font-sans text-base font-semibold" style={{ color: colors.danger }}>
            This permanently deletes your account
          </Text>
          <Text className="mt-2 font-sans text-sm text-muted-foreground">
            Your connected banks, transactions, budgets, goals, and coach connections are erased
            after a grace period. This cannot be undone once the grace period ends.
          </Text>
          <View className="mt-4">
            <Input
              label={`Type ${CONFIRM_WORD} to confirm`}
              value={confirmText}
              onChangeText={setConfirmText}
              autoCapitalize="characters"
              autoCorrect={false}
            />
          </View>
          <View className="mt-4">
            <Button
              variant="danger"
              disabled={confirmText.trim() !== CONFIRM_WORD}
              loading={requestDeletion.isPending}
              onPress={() => requestDeletion.mutate()}
            >
              Delete my account
            </Button>
          </View>
        </Card>
      </ScrollView>
    </Screen>
  );
}
