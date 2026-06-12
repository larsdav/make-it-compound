/**
 * Pins the API error-response CONTRACT (Gap 7): everything `apiError()` and
 * its helpers emit must parse against `apiErrorResponseSchema`, and the
 * stable code constants must never drift (mobile branches on them).
 */

import {
  apiError,
  unauthorized,
  forbidden,
  notFound,
  badRequest,
  rateLimited,
  serverError,
  apiErrorResponseSchema,
  parseApiErrorBody,
  METHOD_ERROR_CODES,
  HOUSEHOLD_INVITE_ERROR_CODES,
} from "@/lib/api/errors";

async function body(res: Response): Promise<unknown> {
  return res.json();
}

describe("apiError wire shape", () => {
  it.each([
    ["unauthorized", unauthorized()],
    ["forbidden",    forbidden()],
    ["notFound",     notFound()],
    ["badRequest",   badRequest()],
    ["rateLimited",  rateLimited(30)],
    ["serverError",  serverError()],
  ])("%s helper parses against the schema with a code", async (_name, res) => {
    const parsed = apiErrorResponseSchema.parse(await body(res as unknown as Response));
    expect(parsed.error.length).toBeGreaterThan(0);
    expect(typeof parsed.code).toBe("string");
  });

  it("apiError carries code + issues + extra fields through", async () => {
    const res = apiError(409, "Conflict", {
      code:   "stale_buckets",
      issues: ["Groceries", "Joy fund"],
      extra:  { hint: "force" },
    });
    const parsed = apiErrorResponseSchema.parse(await body(res as unknown as Response));
    expect(parsed).toMatchObject({
      error:  "Conflict",
      code:   "stale_buckets",
      issues: ["Groceries", "Joy fund"],
      hint:   "force",
    });
  });

  it("parseApiErrorBody tolerates junk without throwing", () => {
    expect(parseApiErrorBody(null)).toBeNull();
    expect(parseApiErrorBody("oops")).toBeNull();
    expect(parseApiErrorBody({ message: "legacy" })).toBeNull();
    expect(parseApiErrorBody({ error: "x", code: "y" })).toMatchObject({ error: "x", code: "y" });
  });
});

describe("stable error codes (mobile contract — never rename)", () => {
  it("method-system codes", () => {
    expect(METHOD_ERROR_CODES).toEqual({
      coachControlsMethod: "coach_controls_method",
      sameMethod:          "same_method",
      methodUnavailable:   "method_unavailable",
      notFound:            "not_found",
      notRestorable:       "not_restorable",
      setupExpired:        "setup_expired",
      methodMismatch:      "method_mismatch",
      alreadyComplete:     "already_complete",
      staleBuckets:        "stale_buckets",
      ownerOnly:           "owner_only",
      incomeSynced:        "income_synced",
    });
  });

  it("household-invite codes", () => {
    expect(HOUSEHOLD_INVITE_ERROR_CODES).toEqual({
      invalidToken:       "invalid_token",
      alreadyRedeemed:    "already_redeemed",
      expired:            "expired",
      ownInvite:          "own_invite",
      householdFull:      "household_full",
      alreadyInHousehold: "already_in_household",
      selfInvite:         "self_invite",
      tooManyPending:     "too_many_pending",
    });
  });
});
