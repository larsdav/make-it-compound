import { Pressable, Text, View } from "react-native";
import type { SessionNote } from "@compound/shared";
import { formatDate } from "@compound/shared";
import {
  SESSION_TYPE_LABELS,
  noteBodyWithoutHeading,
  sessionTypeForNote,
} from "../../constants/noteTemplates";
import { Card } from "./Card";
import { Badge } from "./Badge";
import { colors } from "../../constants/colors";

export interface NoteCardProps {
  note: SessionNote;
  /** Expanded shows the full body; collapsed shows the first 3 lines. */
  expanded: boolean;
  onToggle: () => void;
  /** Context menu (Edit / Delete) — disabled while the note is saving. */
  onLongPress?: () => void;
  /** True for the optimistic placeholder while the create is in flight. */
  pending?: boolean;
}

/** One session note in the notes list. Tap toggles inline expansion;
 *  long-press opens the edit/delete menu. */
export function NoteCard({ note, expanded, onToggle, onLongPress, pending = false }: NoteCardProps) {
  const type = sessionTypeForNote(note.note);
  const body = noteBodyWithoutHeading(note.note);
  const preview = expanded ? body : body.split("\n").slice(0, 3).join("\n");

  return (
    <Card style={{ marginBottom: 10, opacity: pending ? 0.6 : 1 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Session note from ${formatDate(note.sessionDate)}`}
        accessibilityHint="Tap to expand, long-press to edit or delete"
        onPress={onToggle}
        onLongPress={pending ? undefined : onLongPress}
        style={{ minHeight: 44 }}
      >
        <View className="flex-row items-center justify-between">
          <Text className="font-sans text-sm font-semibold text-foreground">
            {formatDate(note.sessionDate)}
          </Text>
          <View className="flex-row items-center gap-2">
            {pending ? (
              <Text className="font-sans text-xs" style={{ color: colors.warning }}>
                Saving...
              </Text>
            ) : null}
            <Badge
              label={SESSION_TYPE_LABELS[type]}
              variant={type === "adhoc" ? "default" : "info"}
            />
          </View>
        </View>
        <Text className="mt-2 font-sans text-sm text-foreground" numberOfLines={expanded ? undefined : 3}>
          {preview || "(empty note)"}
        </Text>
        {!expanded && body.split("\n").length > 3 ? (
          <Text className="mt-1 font-sans text-xs font-semibold text-primary">Show more</Text>
        ) : null}
      </Pressable>
    </Card>
  );
}
