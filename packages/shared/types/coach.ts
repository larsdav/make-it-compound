/**
 * Coach-platform wire types.
 *
 * Messages re-export from the root responses schema. The coach directory
 * shape is derived from GET /api/coaches/directory. The coach client
 * list/detail REST mirrors do not exist yet (web renders them via Server
 * Components) — those are Session 2/3 backend work; see
 * mobile/docs/session-handoff.md.
 */

export type {
  CoachMessageResponse as CoachMessage,
  CoachMessagesResponse,
  CoachMessageSendResponse,
  HouseholdMemberResponse,
  HouseholdResponse,
  NotificationResponse as AppNotification,
  NotificationsResponse,
} from "../../../schemas/api/responses";

/** One row of GET /api/coaches/directory (subscriber-gated, non-personalized;
 *  name is privacy-reduced to first name + last initial server-side). */
export interface CoachDirectoryEntry {
  id:          string;
  firstName:   string;
  lastInitial: string;
  /** Truncated to 120 chars server-side. */
  bio:         string;
  specialties: string[];
  bookingUrl:  string;
  avatarUrl:   string | null;
}

export interface CoachDirectoryResponse {
  coaches:    CoachDirectoryEntry[];
  nextCursor: string | null;
}
