/**
 * Request Zod schemas for coach-payments mutations, shared by the REST routes
 * (`/api/coach/payments/*`) and the web Server Actions so both validate input
 * identically. Response shapes live in schemas/api/responses.ts; these are the
 * inbound payloads.
 */

import { z } from "zod";

export const saveCoachServiceSchema = z
  .object({
    id:                z.string().uuid().optional(),
    name:              z.string().trim().min(1, "Name is required").max(120),
    description:       z.string().trim().max(2000).nullish(),
    kind:              z.enum(["one_off", "package", "recurring"]),
    amountCents:       z.number().int().min(0).max(100_000_000), // ≤ $1,000,000
    currency:          z.string().trim().length(3).toUpperCase().optional(),
    recurringInterval: z.enum(["month", "year"]).nullish(),
  })
  .refine(
    (v) => (v.kind === "recurring" ? v.recurringInterval != null : v.recurringInterval == null),
    { message: "A recurring service needs an interval; a non-recurring one must not have one.", path: ["recurringInterval"] },
  );
export type SaveCoachServiceRequest = z.infer<typeof saveCoachServiceSchema>;

export const issueCoachInvoiceSchema = z
  .object({
    clientUserId: z.string().uuid("Invalid client id"),
    serviceId:    z.string().uuid().nullish(),
    amountCents:  z.number().int().min(0).max(100_000_000).optional(),
    currency:     z.string().trim().length(3).toUpperCase().optional(),
    memo:         z.string().trim().max(2000).nullish(),
    payLinkUrl:   z.string().trim().url("Enter a valid link").max(2000).nullish(),
    dueAt:        z.string().datetime({ offset: true }).nullish(),
    /** Send the invoice immediately after issuing (draft → sent + email). */
    send:         z.boolean().optional(),
  })
  .refine((v) => v.serviceId != null || v.amountCents != null, {
    message: "Choose a service or enter an amount.",
    path: ["amountCents"],
  });
export type IssueCoachInvoiceRequest = z.infer<typeof issueCoachInvoiceSchema>;
