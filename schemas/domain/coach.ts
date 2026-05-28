/**
 * Coach-connection domain schemas.
 *
 *   • coachConnectionCodeSchema   — validates user-typed codes (MIC-XXXXXX)
 *   • coachConnectionSchema       — the table row
 *   • connectCoachInputSchema     — body for the "connect a coach" action
 *   • coachAccessLogSchema        — append-only access log row
 *
 * The CODE_ALPHABET is duplicated in SQL (generate_coach_code function) — if
 * one changes, change both.
 */

import { z } from "zod";
import { uuid, isoTimestamp } from "@/schemas/primitives";

// ── Code format ───────────────────────────────────────────────────────────────

/** Readable character set: no 0, 1, I, L, O. 31 chars. */
export const COACH_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const COACH_CODE_PREFIX   = "MIC-";
export const COACH_CODE_LENGTH   = 6;

const codeRegex = new RegExp(`^${COACH_CODE_PREFIX}[${COACH_CODE_ALPHABET}]{${COACH_CODE_LENGTH}}$`);

/**
 * Validate a coach code as typed by a user. Trims + uppercases first so
 * "mic-ab23c4" and " MIC-AB23C4 " both work. Returns the normalised form.
 */
export const coachConnectionCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(codeRegex, `Code must be in the form ${COACH_CODE_PREFIX}XXXXXX.`);

export type CoachConnectionCode = z.infer<typeof coachConnectionCodeSchema>;

// ── Connection lifecycle ──────────────────────────────────────────────────────

export const coachConnectionStatusSchema = z.enum(["pending", "active", "removed"]);

export const coachConnectionSchema = z.object({
  id:           uuid,
  customer_id:  uuid,
  coach_id:     uuid,
  status:       coachConnectionStatusSchema,
  invited_at:   isoTimestamp,
  accepted_at:  isoTimestamp.nullable(),
  removed_at:   isoTimestamp.nullable(),
  created_at:   isoTimestamp,
  updated_at:   isoTimestamp,
});

export type CoachConnectionRecord = z.infer<typeof coachConnectionSchema>;

// ── Inputs ────────────────────────────────────────────────────────────────────

/** Body for POST /api/coach/connect (customer connects to a coach). */
export const connectCoachInputSchema = z.object({
  code: coachConnectionCodeSchema,
  captchaToken: z.string().max(2048).optional(),
});

export type ConnectCoachInput = z.infer<typeof connectCoachInputSchema>;

/** Body for POST /api/coach/disconnect (customer removes their coach). */
export const disconnectCoachInputSchema = z.object({});

// ── Access log ────────────────────────────────────────────────────────────────

/**
 * Enumerates the actions a coach can take that are worth logging. Free-form
 * `action` strings are allowed by the table; this enum keeps app-side writers
 * honest.
 */
export const coachActionSchema = z.enum([
  "view_dashboard",
  "view_accounts",
  "view_transactions",
  "view_budget",
  "view_goals",
  "view_analytics",
  "view_profile",
]);

export type CoachAction = z.infer<typeof coachActionSchema>;

export const coachAccessLogSchema = z.object({
  id:           uuid,
  coach_id:     uuid,
  customer_id:  uuid,
  action:       z.string().min(1).max(60),
  metadata:     z.unknown().nullable(),
  created_at:   isoTimestamp,
});

export type CoachAccessLogRecord = z.infer<typeof coachAccessLogSchema>;
