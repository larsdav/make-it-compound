/**
 * Account (Plaid + manual) wire types — re-exported from the repo-root
 * `schemas/api/responses.ts` single source of truth.
 */

export type {
  AccountResponse as Account,
  AccountsResponse,
} from "../../../schemas/api/responses";

/** POST /api/plaid/link-token/create response. */
export interface PlaidLinkTokenResponse {
  link_token: string;
}
