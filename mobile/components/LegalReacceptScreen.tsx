import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import * as WebBrowser from "expo-web-browser";
import * as Haptics from "expo-haptics";
import { useMutation } from "@tanstack/react-query";
import type { LegalDocKey } from "@compound/shared";
import { api } from "../lib/api";
import { queryKeys } from "../constants/queryKeys";
import { queryClient } from "../lib/queryClient";
import { messageForError } from "../lib/errors/messages";
import { Screen } from "./layout/Screen";
import { Button } from "./ui/Button";
import { useToast } from "./ui/Toast";
import { colors } from "../constants/colors";
import { MIN_TOUCH_TARGET } from "../constants/spacing";

const DOC_META: Record<LegalDocKey, { label: string; url: string }> = {
  terms:          { label: "Terms of Service", url: "https://makeitcompound.com/terms" },
  privacy:        { label: "Privacy Policy", url: "https://makeitcompound.com/privacy" },
  // The Coach Agreement is published as a section of the Terms page.
  coachAgreement: { label: "Coach Agreement", url: "https://makeitcompound.com/terms#coach-agreement" },
};

/**
 * Blocking re-acceptance screen — the mobile mirror of the web middleware's
 * /app/legal/reaccept gate. Rendered by the (app) and (coach) layouts when
 * boot's `staleLegalDocs` is non-empty; nothing behind it renders until the
 * user accepts (POST /api/legal/reaccept) and boot is refetched.
 */
export function LegalReacceptScreen({ staleDocs }: { staleDocs: LegalDocKey[] }) {
  const toast = useToast();
  const [checked, setChecked] = useState(false);

  const accept = useMutation({
    mutationFn: api.legal.reaccept,
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      // Boot re-derives staleLegalDocs server-side — the gate clears itself.
      void queryClient.invalidateQueries({ queryKey: queryKeys.boot });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const docs = staleDocs.map((k) => DOC_META[k]);

  return (
    <Screen>
      <View className="flex-1 justify-center px-6">
        <Text className="text-5xl">📜</Text>
        <Text className="mt-4 font-sans text-2xl font-bold text-foreground">
          We&apos;ve updated our terms
        </Text>
        <Text className="mt-2 font-sans text-base text-muted-foreground">
          Please review and accept the updated document{docs.length === 1 ? "" : "s"} to
          keep using Compound.
        </Text>

        <View className="mt-5 gap-1">
          {docs.map((d) => (
            <Pressable
              key={d.label}
              accessibilityRole="link"
              accessibilityLabel={`Read the updated ${d.label}`}
              onPress={() => void WebBrowser.openBrowserAsync(d.url)}
              className="flex-row items-center justify-between rounded-xl bg-surface px-4 active:opacity-70"
              style={{ minHeight: MIN_TOUCH_TARGET + 4 }}
            >
              <Text className="font-sans text-base font-medium text-primary">{d.label}</Text>
              <Text className="font-sans text-lg text-muted-foreground">↗</Text>
            </Pressable>
          ))}
        </View>

        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{ checked }}
          accessibilityLabel="I have read and accept the updated documents"
          onPress={() => setChecked((c) => !c)}
          className="mt-5 flex-row items-center gap-3"
          style={{ minHeight: MIN_TOUCH_TARGET }}
        >
          <View
            className="items-center justify-center rounded-md border-2"
            style={{
              width: 24,
              height: 24,
              borderColor: checked ? colors.primary : colors.border,
              backgroundColor: checked ? colors.primary : "transparent",
            }}
          >
            {checked ? <Text className="text-xs font-bold text-white">✓</Text> : null}
          </View>
          <Text className="flex-1 font-sans text-sm text-foreground">
            I have read and accept the updated document{docs.length === 1 ? "" : "s"}.
          </Text>
        </Pressable>

        <View className="mt-5">
          <Button
            onPress={() => accept.mutate()}
            loading={accept.isPending}
            disabled={!checked}
          >
            Accept and continue
          </Button>
        </View>
      </View>
    </Screen>
  );
}
