import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { FlashList } from "@shopify/flash-list";
import { useLocalSearchParams } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import DateTimePicker from "@react-native-community/datetimepicker";
import * as Haptics from "expo-haptics";
import type { SessionNote, SessionNotesResponse } from "@compound/shared";
import { formatDate } from "@compound/shared";
import { api } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import {
  SESSION_TYPE_LABELS,
  noteTemplates,
  sessionTypeForNote,
  type SessionNoteType,
} from "@/constants/noteTemplates";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import {
  ActionSheet,
  BottomSheet,
  Button,
  EmptyState,
  ErrorState,
  NoteCard,
  SkeletonRow,
  useToast,
} from "@/components/ui";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

const SESSION_TYPES: SessionNoteType[] = ["initial", "checkin", "goal-review", "adhoc"];

const TEMPLATE_CHIPS: { key: SessionNoteType | "blank"; label: string }[] = [
  { key: "blank", label: "Blank" },
  { key: "initial", label: "Initial Assessment" },
  { key: "checkin", label: "Monthly Check-in" },
  { key: "goal-review", label: "Goal Review" },
];

const TYPE_HEADING: Record<Exclude<SessionNoteType, "adhoc">, string> = {
  initial: "## Initial Assessment",
  checkin: "## Monthly Check-in",
  "goal-review": "## Goal Review",
};

function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Final wire body: typed badge convention = a recognized leading heading.
 *  If the coach picked a non-adhoc type and the draft doesn't already start
 *  with a recognized heading, prepend that type's heading. */
function bodyForSave(draft: string, type: SessionNoteType): string {
  const trimmed = draft.trim();
  if (type === "adhoc") return trimmed;
  if (sessionTypeForNote(trimmed) !== "adhoc") return trimmed;
  return `${TYPE_HEADING[type]}\n\n${trimmed}`;
}

export default function ClientNotesScreen() {
  const { id, newNote } = useLocalSearchParams<{ id: string; newNote?: string }>();
  const clientId = id ?? "";
  const toast = useToast();
  const notesKey = queryKeys.coach.clients.notes(clientId);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [menuNote, setMenuNote] = useState<SessionNote | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SessionNote | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editingNote, setEditingNote] = useState<SessionNote | null>(null);
  const [draftType, setDraftType] = useState<SessionNoteType>("checkin");
  const [draftDate, setDraftDate] = useState<Date>(new Date());
  const [showDatePicker, setShowDatePicker] = useState(Platform.OS === "ios");
  const [draftBody, setDraftBody] = useState("");
  const [pendingId, setPendingId] = useState<string | null>(null);

  const notes = useQuery({
    queryKey: notesKey,
    queryFn: () => api.coach.getNotes(clientId),
    enabled: clientId.length > 0,
    staleTime: 60 * 1000,
  });

  const openNewNote = useCallback(() => {
    setEditingNote(null);
    setDraftType("checkin");
    setDraftDate(new Date());
    setDraftBody("");
    setSheetOpen(true);
  }, []);

  // "Add note" quick action on the client dashboard deep-links here with
  // ?newNote=1 — auto-open the composer once.
  useEffect(() => {
    if (newNote === "1") openNewNote();
  }, [newNote, openNewNote]);

  const create = useMutation({
    mutationFn: (vars: { note: string; sessionDate: string }) =>
      api.coach.createNote(clientId, vars),
    onMutate: async (vars) => {
      await queryClient.cancelQueries({ queryKey: notesKey });
      const previous = queryClient.getQueryData<SessionNotesResponse>(notesKey);
      const tempId = `temp-${Date.now()}`;
      setPendingId(tempId);
      const nowIso = new Date().toISOString();
      queryClient.setQueryData<SessionNotesResponse>(notesKey, (old) => ({
        notes: [
          {
            id: tempId,
            clientId,
            note: vars.note,
            sessionDate: vars.sessionDate,
            createdAt: nowIso,
            updatedAt: nowIso,
          },
          ...(old?.notes ?? []),
        ],
      }));
      setSheetOpen(false);
      return { previous };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(notesKey, ctx.previous);
      setPendingId(null);
      // Keep the sheet open with the draft intact so nothing is lost.
      setSheetOpen(true);
      toast.show({ message: messageForError(err), variant: "error" });
    },
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setPendingId(null);
      setDraftBody("");
      void queryClient.invalidateQueries({ queryKey: notesKey });
      void queryClient.invalidateQueries({ queryKey: queryKeys.coach.clients.detail(clientId) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.coach.clients.all });
    },
  });

  const update = useMutation({
    mutationFn: (vars: { noteId: string; note: string; sessionDate: string }) =>
      api.coach.updateNote(clientId, vars.noteId, {
        note: vars.note,
        sessionDate: vars.sessionDate,
      }),
    onMutate: async (vars) => {
      await queryClient.cancelQueries({ queryKey: notesKey });
      const previous = queryClient.getQueryData<SessionNotesResponse>(notesKey);
      queryClient.setQueryData<SessionNotesResponse>(notesKey, (old) =>
        old && {
          notes: old.notes.map((n) =>
            n.id === vars.noteId ? { ...n, note: vars.note, sessionDate: vars.sessionDate } : n,
          ),
        },
      );
      setSheetOpen(false);
      return { previous };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(notesKey, ctx.previous);
      setSheetOpen(true);
      toast.show({ message: messageForError(err), variant: "error" });
    },
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setEditingNote(null);
      setDraftBody("");
      void queryClient.invalidateQueries({ queryKey: notesKey });
      void queryClient.invalidateQueries({ queryKey: queryKeys.coach.clients.detail(clientId) });
    },
  });

  const remove = useMutation({
    mutationFn: (noteId: string) => api.coach.deleteNote(clientId, noteId),
    onMutate: async (noteId) => {
      await queryClient.cancelQueries({ queryKey: notesKey });
      const previous = queryClient.getQueryData<SessionNotesResponse>(notesKey);
      queryClient.setQueryData<SessionNotesResponse>(notesKey, (old) =>
        old && { notes: old.notes.filter((n) => n.id !== noteId) },
      );
      return { previous };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(notesKey, ctx.previous);
      toast.show({ message: messageForError(err), variant: "error" });
    },
    onSuccess: () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      void queryClient.invalidateQueries({ queryKey: notesKey });
      void queryClient.invalidateQueries({ queryKey: queryKeys.coach.clients.detail(clientId) });
    },
  });

  const startEdit = useCallback((note: SessionNote) => {
    setEditingNote(note);
    setDraftType(sessionTypeForNote(note.note));
    setDraftBody(note.note);
    const [y, m, d] = note.sessionDate.split("-").map(Number) as [number, number, number];
    setDraftDate(new Date(y, m - 1, d));
    setSheetOpen(true);
  }, []);

  const save = useCallback(() => {
    const body = editingNote
      ? draftBody.trim() // edits keep the body verbatim (heading already in place)
      : bodyForSave(draftBody, draftType);
    if (!body) return;
    if (editingNote) {
      update.mutate({ noteId: editingNote.id, note: body, sessionDate: isoDate(draftDate) });
    } else {
      create.mutate({ note: body, sessionDate: isoDate(draftDate) });
    }
  }, [editingNote, draftBody, draftType, draftDate, update, create]);

  const list = useMemo(() => notes.data?.notes ?? [], [notes.data]);

  return (
    <Screen>
      <Header title="Session notes" />
      <Text className="px-4 pb-2 font-sans text-xs text-muted-foreground">
        Coach-private and encrypted at rest — your client never sees these.
      </Text>

      {notes.isLoading ? (
        <View>
          {[0, 1, 2, 3].map((i) => (
            <SkeletonRow key={i} />
          ))}
        </View>
      ) : notes.isError ? (
        <ErrorState onRetry={() => void notes.refetch()} />
      ) : (
        <FlashList
          data={list}
          keyExtractor={(n) => n.id}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 96 }}
          refreshControl={
            <RefreshControl
              refreshing={notes.isRefetching}
              onRefresh={() => void notes.refetch()}
              tintColor={colors.primary}
            />
          }
          ListEmptyComponent={
            <EmptyState
              icon="📝"
              title="No session notes yet"
              body="Capture what happened in each session — only you can see these."
              action={{ label: "Write your first note", onPress: openNewNote }}
            />
          }
          renderItem={({ item }) => (
            <NoteCard
              note={item}
              expanded={expandedId === item.id}
              onToggle={() => setExpandedId((cur) => (cur === item.id ? null : item.id))}
              onLongPress={() => setMenuNote(item)}
              pending={item.id === pendingId}
            />
          )}
        />
      )}

      {/* New note FAB */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="New note"
        onPress={openNewNote}
        className="absolute bottom-5 right-5 items-center justify-center rounded-full active:opacity-90"
        style={{
          width: 56,
          height: 56,
          backgroundColor: colors.primary,
          shadowColor: "#1A1A18",
          shadowOffset: { width: 0, height: 2 },
          shadowOpacity: 0.2,
          shadowRadius: 6,
          elevation: 5,
        }}
      >
        <Text className="font-sans text-2xl text-white">＋</Text>
      </Pressable>

      {/* Composer sheet */}
      <BottomSheet isOpen={sheetOpen} onClose={() => setSheetOpen(false)} snapPoints={[0.9, 0.95]}>
        <View className="flex-1 px-4">
          <Text className="mb-3 font-sans text-lg font-semibold text-foreground">
            {editingNote ? "Edit note" : "New session note"}
          </Text>
          <ScrollView keyboardShouldPersistTaps="handled" className="flex-1">
            {/* Session type — segmented control */}
            <View className="mb-3 flex-row overflow-hidden rounded-xl border border-border">
              {SESSION_TYPES.map((t) => (
                <Pressable
                  key={t}
                  accessibilityRole="button"
                  accessibilityState={{ selected: draftType === t }}
                  onPress={() => setDraftType(t)}
                  className="flex-1 items-center justify-center"
                  style={{
                    minHeight: MIN_TOUCH_TARGET,
                    backgroundColor: draftType === t ? colors.primary : colors.surface,
                  }}
                >
                  <Text
                    className="px-1 text-center font-sans text-xs font-medium"
                    style={{ color: draftType === t ? "#FFFFFF" : colors.foreground }}
                    numberOfLines={1}
                  >
                    {SESSION_TYPE_LABELS[t]}
                  </Text>
                </Pressable>
              ))}
            </View>

            {/* Session date */}
            <View className="mb-3 flex-row items-center justify-between">
              <Text className="font-sans text-sm font-medium text-foreground">Session date</Text>
              {Platform.OS === "android" ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Change session date"
                  onPress={() => setShowDatePicker(true)}
                  className="items-center justify-center rounded-xl border border-border px-3 active:opacity-70"
                  style={{ minHeight: MIN_TOUCH_TARGET }}
                >
                  <Text className="font-sans text-sm text-primary">
                    {formatDate(isoDate(draftDate))}
                  </Text>
                </Pressable>
              ) : null}
            </View>
            {showDatePicker ? (
              <DateTimePicker
                value={draftDate}
                mode="date"
                maximumDate={new Date()}
                onChange={(_e, d) => {
                  if (Platform.OS === "android") setShowDatePicker(false);
                  if (d) setDraftDate(d);
                }}
              />
            ) : null}

            {/* Template chips (new notes only — a template replaces the draft) */}
            {!editingNote ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 8 }}
                style={{ marginBottom: 12 }}
              >
                {TEMPLATE_CHIPS.map((tpl) => (
                  <Pressable
                    key={tpl.key}
                    accessibilityRole="button"
                    accessibilityLabel={`Use ${tpl.label} template`}
                    onPress={() => {
                      if (tpl.key === "blank") {
                        setDraftBody("");
                        setDraftType("adhoc");
                      } else {
                        setDraftBody(noteTemplates[tpl.key as Exclude<SessionNoteType, "adhoc">]);
                        setDraftType(tpl.key as SessionNoteType);
                      }
                    }}
                    className="items-center justify-center rounded-full border border-border px-4 active:opacity-70"
                    style={{ minHeight: MIN_TOUCH_TARGET - 8, backgroundColor: colors.surface }}
                  >
                    <Text className="font-sans text-sm text-foreground">{tpl.label}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            ) : null}

            {/* Body */}
            <TextInput
              value={draftBody}
              onChangeText={setDraftBody}
              placeholder="What happened in this session?"
              placeholderTextColor={colors.mutedForeground}
              multiline
              autoFocus
              textAlignVertical="top"
              className="rounded-xl border border-border bg-surface p-3 font-sans text-base text-foreground"
              style={{ minHeight: 220 }}
              accessibilityLabel="Note body"
            />
          </ScrollView>

          {/* Sticky save */}
          <View className="pb-4 pt-2">
            <Button
              onPress={save}
              loading={create.isPending || update.isPending}
              disabled={draftBody.trim().length === 0}
            >
              {editingNote ? "Save changes" : "Save note"}
            </Button>
          </View>
        </View>
      </BottomSheet>

      {/* Long-press menu */}
      <ActionSheet
        isOpen={menuNote !== null}
        onClose={() => setMenuNote(null)}
        title={menuNote ? `Note from ${formatDate(menuNote.sessionDate)}` : undefined}
        actions={[
          {
            label: "Edit",
            onPress: () => {
              if (menuNote) startEdit(menuNote);
              setMenuNote(null);
            },
          },
          {
            label: "Delete",
            variant: "danger",
            onPress: () => {
              setDeleteTarget(menuNote);
              setMenuNote(null);
            },
          },
        ]}
      />

      {/* Delete confirmation */}
      <ActionSheet
        isOpen={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        title="Delete this session note? This can't be undone."
        actions={[
          {
            label: "Delete note",
            variant: "danger",
            onPress: () => {
              if (deleteTarget) remove.mutate(deleteTarget.id);
              setDeleteTarget(null);
            },
          },
        ]}
      />
    </Screen>
  );
}
