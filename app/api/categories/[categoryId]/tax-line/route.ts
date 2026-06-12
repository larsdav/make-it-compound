import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { auditAction } from "@/lib/audit";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError } from "@/lib/api-error";

// Note: `mortgage_interest` and `student_loan_interest` are NOT in this list.
// Those values are derived from the 1098/1098-E manual inputs on /app/taxes
// because banks don't reliably split principal vs interest on the feed, and
// a category sum would over-count by 5-10x.
const VALID_TAX_LINES = [
  "charitable", "medical", "state_taxes",
  "business_expense", "education", "child_care",
] as const;

const schema = z.object({
  taxLine: z.enum(VALID_TAX_LINES).nullable(),
});

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ categoryId: string }> },
): Promise<Response> {
  const user = await getApiUser();
  if (!user) return apiError(401, "Unauthorized");

  const { categoryId } = await params;
  if (!z.string().uuid().safeParse(categoryId).success) return apiError(400, "Invalid categoryId");

  let body: z.infer<typeof schema>;
  try {
    body = schema.parse(await request.json());
  } catch {
    return apiError(400, "Invalid request body");
  }

  const env = await getEnvAsync();

  // Verify ownership
  const cat = await env.DB_CORE
    .prepare("SELECT id FROM categories WHERE id = ? AND user_id = ? LIMIT 1")
    .bind(categoryId, user.id)
    .first<{ id: string }>();

  if (!cat) return apiError(404, "Category not found");

  await env.DB_CORE
    .prepare("UPDATE categories SET tax_line = ? WHERE id = ? AND user_id = ?")
    .bind(body.taxLine ?? null, categoryId, user.id)
    .run();

  void auditAction({
    userId:       user.id,
    action:       "category.tax_line_set",
    resourceType: "category",
    resourceId:   categoryId,
    success:      true,
    metadata:     { taxLine: body.taxLine ?? null },
  });

  return NextResponse.json({ ok: true });
}
