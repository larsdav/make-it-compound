import { useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from "react-native";
import * as Haptics from "expo-haptics";
import { api } from "@/lib/api";
import { messageForError } from "@/lib/errors/messages";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { Button, Input, Card, useToast } from "@/components/ui";
import { PlusUpsellCard } from "@/components/billing/PlusUpsell";
import { Skeleton } from "@/components/ui/Skeleton";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

interface Exchange {
  id: number;
  question: string;
  answer: string;
  /** Methodology-neutral name of the budget method the answer was framed
   *  with (method badge — AI-generated UI names its method; web parity). */
  methodName: string | null;
}

const SUGGESTIONS = [
  "How much do I have left in my budget this month?",
  "What are my top spending categories lately?",
  "How am I doing on my goals?",
  "What's my savings rate?",
];

const MAX_EXCHANGES = 5;

/**
 * "Ask Compound" — AI Q&A over your own numbers. POST /api/ask runs a
 * Workers-AI classify→answer pipeline server-side (lib/ai/ask.ts); your
 * data never leaves Compound. Stateless: the last 5 exchanges live in
 * component state only, and answers render as plain text.
 */
export default function AskScreen() {
  const toast = useToast();
  const { planTier } = useCurrentUser();
  const isPlus = planTier === "plus";
  const scrollRef = useRef<ScrollView>(null);
  const [draft, setDraft] = useState("");
  const [pendingQuestion, setPendingQuestion] = useState<string | null>(null);
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const pending = pendingQuestion !== null;

  const ask = async (question: string) => {
    const trimmed = question.trim();
    if (!trimmed || pending) return;
    setPendingQuestion(trimmed);
    setDraft("");
    requestAnimationFrame(() => scrollRef.current?.scrollToEnd({ animated: true }));
    try {
      const res = await api.ask.question(trimmed);
      setExchanges((xs) =>
        [
          ...xs,
          { id: Date.now(), question: trimmed, answer: res.answer, methodName: res.methodName ?? null },
        ].slice(-MAX_EXCHANGES),
      );
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      requestAnimationFrame(() => scrollRef.current?.scrollToEnd({ animated: true }));
    } catch (err) {
      toast.show({ message: messageForError(err), variant: "error" });
    } finally {
      setPendingQuestion(null);
    }
  };

  // Ask is a Compound Plus feature — the server enforces it (402 plus_required).
  // Show the store-safe upsell wall for base users instead of letting them type
  // a question only to hit a generic error toast on the 402 (web shows the
  // equivalent UpgradeToPlus wall). No in-app purchase — points to the web.
  if (!isPlus) {
    return (
      <Screen>
        <Header title="Ask Compound" />
        <ScrollView contentContainerStyle={{ padding: 16 }}>
          <PlusUpsellCard
            title="Ask Compound is a Plus feature"
            body="Upgrade to Compound Plus to ask questions about your budget, spending, goals, and debts — answered privately from your own numbers. Manage your plan on the web."
          />
        </ScrollView>
      </Screen>
    );
  }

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
          {exchanges.length === 0 && !pending ? (
            <Card>
              <Text className="font-sans text-sm text-muted-foreground">
                Ask a question about your own money — Compound answers from your budget,
                spending, goals, and debts, privately. Try one of these:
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
            <>
              {exchanges.map((x) => (
                <View key={x.id} className="mb-3">
                  <View
                    className="mb-1.5 max-w-[85%] self-end rounded-2xl px-3 py-2"
                    style={{ backgroundColor: colors.primary }}
                  >
                    <Text className="font-sans text-sm" style={{ color: colors.onPrimary }}>
                      {x.question}
                    </Text>
                  </View>
                  <View
                    className="max-w-[85%] self-start rounded-2xl px-3 py-2"
                    style={{ backgroundColor: colors.muted }}
                  >
                    <Text className="font-sans text-sm text-foreground">{x.answer}</Text>
                    {x.methodName ? (
                      <Text className="mt-1 font-sans text-[11px] text-muted-foreground">
                        Based on your {x.methodName} budget
                      </Text>
                    ) : null}
                  </View>
                </View>
              ))}
              {pendingQuestion !== null && (
                <View className="mb-3">
                  <View
                    className="mb-1.5 max-w-[85%] self-end rounded-2xl px-3 py-2"
                    style={{ backgroundColor: colors.primary }}
                  >
                    <Text className="font-sans text-sm" style={{ color: colors.onPrimary }}>
                      {pendingQuestion}
                    </Text>
                  </View>
                  <View
                    className="max-w-[85%] gap-2 self-start rounded-2xl px-3 py-3"
                    style={{ backgroundColor: colors.surface, width: "70%" }}
                  >
                    <Skeleton height={12} width="100%" />
                    <Skeleton height={12} width="75%" />
                  </View>
                </View>
              )}
            </>
          )}
        </ScrollView>
        <View className="px-4 pb-4 pt-1">
          <View className="flex-row items-end gap-2">
            <View className="flex-1">
              <Input
                value={draft}
                onChangeText={setDraft}
                placeholder="Ask about your money..."
                maxLength={500}
                returnKeyType="send"
                onSubmitEditing={() => void ask(draft)}
              />
            </View>
            <Button
              size="md"
              loading={pending}
              disabled={draft.trim().length === 0}
              onPress={() => void ask(draft)}
            >
              Ask
            </Button>
          </View>
          <Text className="mt-1.5 font-sans text-xs text-muted-foreground">
            Compound observes your data — not financial advice.
          </Text>
        </View>
      </KeyboardAvoidingView>
    </Screen>
  );
}
