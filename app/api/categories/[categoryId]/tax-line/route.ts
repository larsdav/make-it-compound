import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getRequestUser } from "@/lib/auth/request-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError } from "@/lib/api-error";

const VALID_TAX_LINES = [
  "mortgage_interest", "charitable", "medical", "state_taxes",
  "business_expense", "education", "child_care",
] as const;

const schema = z.object({
  taxLine: z.enum(VALID_TAX_LINES).nullable(),
});

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ categoryId: string }> },
): Promise<NextResponse> {
  const user = await getRequestUser();
  if (!user) return apiError(401, "Unauthorized");

  const { categoryId } = await params;
  if (!categoryId) return apiError(400, "Missing categoryId");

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

  return NextResponse.json({ ok: true });
}
