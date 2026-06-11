import { useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from "react-native";
import * as Haptics from "expo-haptics";
import { api } from "@/lib/api";
import { messageForError } from "@/lib/errors/messages";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { Button, Card, Input, useToast } from "@/components/ui";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

interface Exchange {
  id: number;
  question: string;
  answer: string;
  understood: boolean;
}

const SUGGESTIONS = [
  "How much did I spend on groceries this month?",
  "What did I spend at Amazon last month?",
  "How much did I save this year?",
  "What's my biggest category this month?",
];

/**
 * "Ask Compound" — deterministic Q&A over your own numbers
 * (POST /api/ask parses intent + runs one scoped aggregate; no AI cost,
 * no data leaves the worker).
 */
export default function AskScreen() {
  const toast = useToast();
  const scrollRef = useRef<ScrollView>(null);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [exchanges, setExchanges] = useState<Exchange[]>([]);

  const ask = async (question: string) => {
    const trimmed = question.trim();
    if (trimmed.length < 2 || pending) return;
    setPending(true);
    setDraft("");
    try {
      const res = await api.ask.question(trimmed);
      setExchanges((xs) => [
        ...xs,
        { id: Date.now(), question: trimmed, answer: res.answer, understood: res.understood },
      ]);
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      requestAnimationFrame(() => scrollRef.current?.scrollToEnd({ animated: true }));
    } catch (err) {
      toast.show({ message: messageForError(err), variant: "error" });
    } finally {
      setPending(false);
    }
  };

  return (
    <Screen>
      <Header title="Ask Compound" />
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <ScrollView
          ref={scrollRef}
          contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 16 }}
        >
          {exchanges.length === 0 ? (
            <Card>
              <Text className="font-sans text-sm text-muted-foreground">
                Ask a question about your own money — Compound answers from your transactions,
                instantly and privately. Try one of these:
              </Text>
              <View className="mt-3 gap-2">
                {SUGGESTIONS.map((s) => (
                  <Pressable
                    key={s}
                    accessibilityRole="button"
                    onPress={() => void ask(s)}
                    className="rounded-xl border px-3 py-2.5 active:opacity-70"
                    style={{ borderColor: colors.border, minHeight: MIN_TOUCH_TARGET }}
                  >
                    <Text className="font-sans text-sm text-primary">{s}</Text>
                  </Pressable>
                ))}
              </View>
            </Card>
          ) : (
            exchanges.map((x) => (
              <View key={x.id} className="mb-3">
                <View
                  className="mb-1.5 max-w-[85%] self-end rounded-2xl px-3 py-2"
                  style={{ backgroundColor: colors.primary }}
                >
                  <Text className="font-sans text-sm text-white">{x.question}</Text>
                </View>
                <View
                  className="max-w-[85%] self-start rounded-2xl px-3 py-2"
                  style={{ backgroundColor: x.understood ? colors.muted : colors.warningSurface }}
                >
                  <Text className="font-sans text-sm text-foreground">{x.answer}</Text>
                </View>
              </View>
            ))
          )}
        </ScrollView>
        <View className="flex-row items-end gap-2 px-4 pb-4 pt-1">
          <View className="flex-1">
            <Input
              value={draft}
              onChangeText={setDraft}
              placeholder="Ask about your money..."
              maxLength={200}
              returnKeyType="send"
              onSubmitEditing={() => void ask(draft)}
            />
          </View>
          <Button
            size="md"
            loading={pending}
            disabled={draft.trim().length < 2}
            onPress={() => void ask(draft)}
          >
            Ask
          </Button>
        </View>
      </KeyboardAvoidingView>
    </Screen>
  );
}
