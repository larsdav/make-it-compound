import { useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useMutation } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api";
import { useAuthStore } from "@/stores/auth";
import { ensureStepUp } from "@/lib/step-up";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { StepUpSheet } from "@/components/StepUpSheet";
import { Button, Card, Input, useToast } from "@/components/ui";
import { colors } from "@/constants/colors";

const CONFIRM_WORD = "DELETE";

export default function DeleteAccountScreen() {
  const toast = useToast();
  const signOut = useAuthStore((s) => s.signOut);
  const [confirmText, setConfirmText] = useState("");
  const [stepUpOpen, setStepUpOpen] = useState(false);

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
      // Step-up gate (specs/security.md) — collect a fresh TOTP code and
      // retry. The full bearer step-up flow shipped 2026-06-10.
      if (err instanceof ApiError && (err.code === "step_up_required" || err.status === 403)) {
        setStepUpOpen(true);
        return;
      }
      toast.show({ message: messageForError(err), variant: "error" });
    },
  });

  const startDeletion = async () => {
    // Pre-mint from the current session when the user verified TOTP recently.
    const status = await ensureStepUp();
    if (status === "needs_code") {
      setStepUpOpen(true);
      return;
    }
    requestDeletion.mutate();
  };

  return (
    <Screen keyboardAware>
      <Header title="Delete Account" />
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
              onPress={() => void startDeletion()}
            >
              Delete my account
            </Button>
          </View>
        </Card>
      </ScrollView>

      <StepUpSheet
        isOpen={stepUpOpen}
        onClose={() => setStepUpOpen(false)}
        actionLabel="delete your account"
        onVerified={() => requestDeletion.mutate()}
      />
    </Screen>
  );
}
