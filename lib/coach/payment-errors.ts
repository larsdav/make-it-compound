/**
 * Coach-payments error → HTTP status + user-facing copy, shared by the REST
 * routes (`/api/coach/payments/*`) and the web Server Actions so the two
 * clients never present a code differently. The codes themselves live in
 * lib/api/errors.ts (`COACH_PAYMENT_ERROR_CODES`) — the stable mobile contract.
 */

import { COACH_PAYMENT_ERROR_CODES, type CoachPaymentErrorCode } from "@/lib/api/errors";

export const COACH_PAYMENT_ERROR_STATUS: Record<CoachPaymentErrorCode, number> = {
  [COACH_PAYMENT_ERROR_CODES.notConnectedClient]: 400,
  [COACH_PAYMENT_ERROR_CODES.serviceArchived]:    409,
  [COACH_PAYMENT_ERROR_CODES.invoiceNotDraft]:    409,
  [COACH_PAYMENT_ERROR_CODES.alreadyPaid]:        409,
  [COACH_PAYMENT_ERROR_CODES.invoiceNotFound]:    404,
  [COACH_PAYMENT_ERROR_CODES.invalidRecurring]:   400,
  [COACH_PAYMENT_ERROR_CODES.paymentsNotOnPlan]:  402,
};

export const COACH_PAYMENT_ERROR_COPY: Record<CoachPaymentErrorCode, string> = {
  [COACH_PAYMENT_ERROR_CODES.notConnectedClient]:
    "You can only invoice clients who are actively connected to you.",
  [COACH_PAYMENT_ERROR_CODES.serviceArchived]:
    "That service has been archived. Pick another service or enter an amount directly.",
  [COACH_PAYMENT_ERROR_CODES.invoiceNotDraft]:
    "This invoice has already been paid, voided, or refunded, so it can't be sent again.",
  [COACH_PAYMENT_ERROR_CODES.alreadyPaid]:
    "This invoice is already in a final state and can't be changed.",
  [COACH_PAYMENT_ERROR_CODES.invoiceNotFound]:
    "We couldn't find that invoice.",
  [COACH_PAYMENT_ERROR_CODES.invalidRecurring]:
    "A recurring service needs a billing interval (monthly or yearly), and a one-off can't have one.",
  [COACH_PAYMENT_ERROR_CODES.paymentsNotOnPlan]:
    "Client invoicing is included with the Pro plan. Upgrade to Pro to bill your clients through Compound.",
};
