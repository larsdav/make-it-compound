/**
 * Session-note type convention — the server stores plain note bodies; the
 * mobile badge type derives from the leading markdown heading.
 */

import { describe, expect, it } from "vitest";
import {
  noteTemplates,
  noteBodyWithoutHeading,
  sessionTypeForNote,
} from "../../constants/noteTemplates";

describe("sessionTypeForNote", () => {
  it("recognizes each template's heading", () => {
    expect(sessionTypeForNote(noteTemplates.initial)).toBe("initial");
    expect(sessionTypeForNote(noteTemplates.checkin)).toBe("checkin");
    expect(sessionTypeForNote(noteTemplates["goal-review"])).toBe("goal-review");
  });

  it("falls back to adhoc for free-form notes", () => {
    expect(sessionTypeForNote("Talked about emergency fund progress.")).toBe("adhoc");
    expect(sessionTypeForNote("")).toBe("adhoc");
  });

  it("ignores leading blank lines before the heading", () => {
    expect(sessionTypeForNote(`\n\n## Goal Review\n\nNotes here`)).toBe("goal-review");
  });
});

describe("noteBodyWithoutHeading", () => {
  it("strips the recognized heading from the preview body", () => {
    const body = noteBodyWithoutHeading("## Monthly Check-in\n\nGreat month overall.");
    expect(body).toBe("Great month overall.");
  });

  it("leaves ad-hoc notes untouched", () => {
    expect(noteBodyWithoutHeading("Plain note.")).toBe("Plain note.");
  });
});
