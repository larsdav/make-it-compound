/**
 * Client-side input schemas for the coach platform. Mirrors of the server
 * route schemas — keep in lockstep with the route files named below.
 */

import { z } from "zod";

/** Server-enforced max (app/api/coach/messages/route.ts MESSAGE_MAX_LENGTH). */
export const COACH_MESSAGE_MAX_LENGTH = 2000;

/** Body for POST /api/coach/messages and
 *  POST /api/coach/clients/[clientId]/messages. */
export const coachMessageSendSchema = z.object({
  body: z.string().trim().min(1, "Message is empty").max(COACH_MESSAGE_MAX_LENGTH),
});
export type CoachMessageSend = z.infer<typeof coachMessageSendSchema>;

/** Query params for GET /api/coaches/directory. */
export const coachDirectoryQuerySchema = z.object({
  specialty: z.string().trim().min(1).max(50).optional(),
  cursor:    z.string().optional(),
  limit:     z.number().int().min(1).max(20).optional(),
});
export type CoachDirectoryQuery = z.infer<typeof coachDirectoryQuerySchema>;
