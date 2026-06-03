/**
 * Client-safe coach-invite constants.
 *
 * Kept in their own module (no `node:crypto` / admin-client imports) so both
 * the server action and the client `BulkInviteForm` can import the cap without
 * dragging server-only code into the browser bundle.
 */

/** Hard cap per bulk-invite submission — bounds runtime + Resend cost per call. */
export const BULK_INVITE_MAX = 50;
