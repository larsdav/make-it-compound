/**
 * Coach messages — the client's thread with their active coach.
 *
 * Mirrors the web /app/coach-thread page + components/coach/MessageThread.
 * Reads /api/coach/messages (404 when the user has no coach → friendly
 * empty state). Optimistic send with rollback. Marks the thread read on
 * mount. Live updates arrive via the realtime WebSocket invalidating
 * qk.coachMessages (see src/realtime/RealtimeProvider).
 */

import { useEffect, useRef, useState } from "react";
import {
  KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet,
  Text, TextInput, View,
} from "react-native";
import { Stack } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ScreenContainer } from "@/components/ScreenContainer";
import { EmptyState } from "@/components/EmptyState";
import { ErrorView } from "@/components/ErrorView";
import { SkeletonList } from "@/components/Skeleton";
import { colors } from "@/theme/colors";
import { typography } from "@/theme/typography";
import { fontFamily } from "@/theme/fonts";
import { ApiError } from "@/api/client";
import {
  getCoachMessages, sendCoachMessage, markCoachThreadRead,
} from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import type { CoachMessage } from "@/api/types";

const MESSAGE_MAX_LENGTH = 4_000;

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}
function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

export default function CoachMessagesScreen() {
  const qc = useQueryClient();
  const scrollRef = useRef<ScrollView>(null);
  const [draft, setDraft] = useState("");

  const query = useQuery({
    queryKey: qk.coachMessages,
    queryFn:  getCoachMessages,
    // 404 = not connected to a coach. Don't retry it.
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 1,
  });

  // Mark read on mount + whenever new messages land.
  useEffect(() => {
    if (query.data) {
      void markCoachThreadRead().then(() => {
        qc.invalidateQueries({ queryKey: qk.boot });
      }).catch(() => {});
    }
  }, [query.data, qc]);

  const sendMut = useMutation({
    mutationFn: (body: string) => sendCoachMessage(body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.coachMessages });
    },
  });

  const notConnected = query.error instanceof ApiError && query.error.status === 404;

  if (notConnected) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Coach" }} />
        <EmptyState
          icon="chatbubbles-outline"
          title="No coach connected"
          body="Connect with a coach to start messaging. You can find one from your dashboard."
        />
      </ScreenContainer>
    );
  }

  if (query.isError) {
    return (
      <ScreenContainer>
        <Stack.Screen options={{ headerShown: true, title: "Coach" }} />
        <View style={styles.errorWrap}>
          <ErrorView message={query.error?.message ?? "Couldn't load."} onRetry={() => query.refetch()} />
        </View>
      </ScreenContainer>
    );
  }

  const messages: CoachMessage[] = query.data?.messages ?? [];
  const coachName = query.data?.counterpartyName ?? null;

  function onSend() {
    const body = draft.trim();
    if (!body || sendMut.isPending) return;
    setDraft("");
    sendMut.mutate(body, {
      onError: () => setDraft(body), // restore on failure
    });
  }

  let lastDateLabel = "";

  return (
    <ScreenContainer>
      <Stack.Screen options={{ headerShown: true, title: coachName ? `Coach · ${coachName}` : "Coach" }} />
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        keyboardVerticalOffset={Platform.OS === "ios" ? 96 : 0}
      >
        {query.isLoading ? (
          <View style={{ paddingTop: 12 }}><SkeletonList rows={6} /></View>
        ) : (
          <ScrollView
            ref={scrollRef}
            contentContainerStyle={styles.thread}
            onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: false })}
          >
            {messages.length === 0 ? (
              <Text style={styles.empty}>No messages yet — say hi 👋</Text>
            ) : (
              messages.map((m) => {
                const dateLabel = formatDate(m.createdAt);
                const showDate = dateLabel !== lastDateLabel;
                lastDateLabel = dateLabel;
                const mine = m.senderRole === "client";
                return (
                  <View key={m.id}>
                    {showDate && <Text style={styles.dateSep}>{dateLabel}</Text>}
                    <View style={[styles.bubbleRow, mine ? styles.rowMine : styles.rowTheirs]}>
                      <View style={[styles.bubble, mine ? styles.bubbleMine : styles.bubbleTheirs]}>
                        <Text style={[styles.bubbleText, mine && styles.bubbleTextMine]}>{m.body}</Text>
                        <Text style={[styles.meta, mine && styles.metaMine]}>
                          {formatTime(m.createdAt)}{mine && m.readAt ? "  ✓ read" : ""}
                        </Text>
                      </View>
                    </View>
                  </View>
                );
              })
            )}
          </ScrollView>
        )}

        <View style={styles.composer}>
          <TextInput
            style={styles.input}
            value={draft}
            onChangeText={setDraft}
            placeholder="Type a message…"
            placeholderTextColor={colors.text.muted}
            multiline
            maxLength={MESSAGE_MAX_LENGTH}
            testID="coach-message-input"
          />
          <Pressable
            onPress={onSend}
            disabled={!draft.trim() || sendMut.isPending}
            style={[styles.sendBtn, (!draft.trim() || sendMut.isPending) && styles.sendBtnDisabled]}
            accessibilityLabel="Send message"
            testID="coach-message-send"
          >
            <Ionicons name="arrow-up" size={20} color={colors.text.inverse} />
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  thread:      { padding: 16, gap: 8, flexGrow: 1 },
  empty:       { ...typography.body, color: colors.text.muted, textAlign: "center", marginTop: 48, fontStyle: "italic" },
  dateSep:     { ...typography.caption, color: colors.text.muted, textAlign: "center", marginVertical: 10, textTransform: "uppercase" },
  bubbleRow:   { flexDirection: "row" },
  rowMine:     { justifyContent: "flex-end" },
  rowTheirs:   { justifyContent: "flex-start" },
  bubble:      { maxWidth: "82%", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 16 },
  bubbleMine:  { backgroundColor: colors.brand.green, borderBottomRightRadius: 4 },
  bubbleTheirs:{ backgroundColor: colors.surface.card, borderColor: colors.surface.border, borderWidth: 1, borderBottomLeftRadius: 4 },
  bubbleText:  { ...typography.body, color: colors.text.primary },
  bubbleTextMine: { color: colors.text.inverse },
  meta:        { ...typography.caption, color: colors.text.muted, marginTop: 4 },
  metaMine:    { color: "rgba(255,255,255,0.75)" },
  composer:    {
    flexDirection: "row", alignItems: "flex-end", gap: 8, padding: 12,
    borderTopColor: colors.surface.border, borderTopWidth: 1, backgroundColor: colors.surface.background,
  },
  input: {
    flex: 1, minHeight: 44, maxHeight: 120, borderRadius: 22,
    borderColor: colors.surface.border, borderWidth: 1,
    paddingHorizontal: 16, paddingVertical: 10,
    backgroundColor: colors.surface.card, color: colors.text.primary,
    fontFamily: fontFamily.regular, fontSize: 15,
  },
  sendBtn: {
    width: 44, height: 44, borderRadius: 22, backgroundColor: colors.brand.green,
    alignItems: "center", justifyContent: "center",
  },
  sendBtnDisabled: { opacity: 0.4 },
  errorWrap: { flex: 1, justifyContent: "center" },
});
