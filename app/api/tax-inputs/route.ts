import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError } from "@/lib/api-error";
import { upsertTaxInputs, FILING_STATUSES } from "@/lib/tax/inputs";

// Dollar amounts arrive as USD strings ("12,345.67") or numbers — we accept
// both and store cents (integers) to avoid the float-rounding bugs that
// chewed up the early budget code. Accept null to clear a field.
const dollarsToCents = z.preprocess((v) => {
  if (v === null || v === "" || v === undefined) return null;
  if (typeof v === "number") return Math.round(v * 100);
  if (typeof v === "string") {
    const n = Number(v.replace(/[$,\s]/g, ""));
    return Number.isFinite(n) ? Math.round(n * 100) : NaN;
  }
  return NaN;
}, z.number().int().nonnegative().nullable());

const schema = z.object({
  taxYear:                       z.number().int().min(2000).max(2100),
  filingStatus:                  z.enum(FILING_STATUSES).nullable().optional(),
  agiCents:                      dollarsToCents.optional(),
  mortgageInterest1098Cents:     dollarsToCents.optional(),
  studentLoanInterest1098ECents: dollarsToCents.optional(),
  scheduleCGrossCents:           dollarsToCents.optional(),
  quarterlyPaidCents:            dollarsToCents.optional(),
  charitableExtraCents:          dollarsToCents.optional(),
  notes:                         z.string().max(2000).nullable().optional(),
});

export async function PUT(request: NextRequest): Promise<NextResponse> {
  const user = await getApiUser();
  if (!user) return apiError(401, "Unauthorized");

  let body: z.infer<typeof schema>;
  try {
    body = schema.parse(await request.json());
  } catch (e) {
    return apiError(400, "Invalid request body", {
      code: "bad_request",
      issues: e instanceof z.ZodError ? e.flatten() : undefined,
    });
  }

  const env = await getEnvAsync();
  const { taxYear, ...patch } = body;
  await upsertTaxInputs(user.id, taxYear, patch, env);

  return NextResponse.json({ ok: true });
}
