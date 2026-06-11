/**
 * Session-note templates + the session-type convention (shared web ↔ mobile).
 *
 * The server's session_notes table has NO `type` column (running-code
 * precedence over the Session-3 brief) — the type badge is derived from the
 * note's leading markdown heading. Notes created from a template carry that
 * heading; "Ad-hoc" is anything without a recognized one. This keeps the
 * wire contract identical on both clients (plain note + date) while still
 * giving each its typed badges.
 */

export type SessionNoteType = "initial" | "checkin" | "goal-review" | "adhoc";

export const SESSION_TYPE_LABELS: Record<SessionNoteType, string> = {
  initial: "Initial",
  checkin: "Check-in",
  "goal-review": "Goal Review",
  adhoc: "Ad-hoc",
};

/** Heading → type mapping. Keep in lockstep with the template bodies below. */
const TYPE_HEADINGS: Record<Exclude<SessionNoteType, "adhoc">, string> = {
  initial: "## Initial Assessment",
  checkin: "## Monthly Check-in",
  "goal-review": "## Goal Review",
};

export const noteTemplates: Record<Exclude<SessionNoteType, "adhoc">, string> = {
  initial: `## Initial Assessment

**Financial goals:**

**Current challenges:**

**Income & expenses overview:**

**Action items for client:**

**Next session focus:**`,

  checkin: `## Monthly Check-in

**Progress since last session:**

**Budget categories to review:**

**Wins this month:**

**Challenges this month:**

**Goals for next month:**`,

  "goal-review": `## Goal Review

**Goal being reviewed:**

**Current progress:**

**What's working:**

**What needs to change:**

**Revised action plan:**`,
};

/** Derive the badge type from a stored note body (first non-empty line). */
export function sessionTypeForNote(note: string): SessionNoteType {
  const firstLine = note.split("\n").find((l) => l.trim().length > 0)?.trim() ?? "";
  for (const [type, heading] of Object.entries(TYPE_HEADINGS) as [Exclude<SessionNoteType, "adhoc">, string][]) {
    if (firstLine === heading) return type;
  }
  return "adhoc";
}

/** Note body sans the recognized type heading — what the list previews show. */
export function noteBodyWithoutHeading(note: string): string {
  const type = sessionTypeForNote(note);
  if (type === "adhoc") return note.trim();
  const heading = TYPE_HEADINGS[type];
  return note.replace(heading, "").trim();
}
