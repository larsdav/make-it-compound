/**
 * Account (Plaid + manual) wire types — re-exported from the repo-root
 * `schemas/api/responses.ts` single source of truth.
 */

export type {
  AccountResponse as Account,
  AccountsResponse,
  /** POST /api/plaid/link-token/create response. */
  PlaidLinkTokenResponse,
} from "../../../schemas/api/responses";
