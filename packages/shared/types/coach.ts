/**
 * Coach-platform wire types.
 *
 * Messages, the client roster, and session notes re-export from the root
 * responses schema (single source of truth — Session 3 added the coach
 * client list/detail + notes CRUD REST mirrors). The coach directory shape
 * is derived from GET /api/coaches/directory.
 */

export type {
  CoachInvitationResponse as CoachInvitation,
  CoachInvitationsResponse,
  CoachReferralsResponse,
  CoachMessageResponse as CoachMessage,
  CoachMessagesResponse,
  CoachMessageSendResponse,
  CoachMineResponse,
  CoachClientResponse as CoachClient,
  CoachClientsResponse,
  CoachClientDetailResponse,
  CoachSeatUsageResponse,
  SponsorshipMutationResponse,
  ClientSponsorshipResponse,
  CoachInvoiceResponse as CoachInvoice,
  CoachInvoicesResponse,
  AssignmentResponse as Assignment,
  AssignmentsResponse,
  DiscussionPointResponse as DiscussionPoint,
  DiscussionPointsResponse,
  SessionNoteResponse as SessionNote,
  SessionNotesResponse,
  SessionNoteCreateResponse,
  NoteSummaryResponse,
  SessionBriefResponse,
  CoachOnboardingProgressResponse,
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
