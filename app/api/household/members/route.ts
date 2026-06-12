import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError } from "@/lib/api-error";
import { getUserHousehold, removeHouseholdMember } from "@/lib/household";
import { auditAction } from "@/lib/audit";

const removeSchema = z.object({ memberId: z.string().uuid() });

/** DELETE — owner removes a household member. */
export async function DELETE(request: NextRequest): Promise<NextResponse> {
  const user = await getApiUser();
  if (!user) return apiError(401, "Unauthorized");

  let body: z.infer<typeof removeSchema>;
  try {
    body = removeSchema.parse(await request.json());
  } catch {
    return apiError(400, "Invalid request body");
  }

  const env = await getEnvAsync();

  const household = await getUserHousehold(user.id, env);
  if (!household) return apiError(404, "No household found");
  if (household.owner_id !== user.id) return apiError(403, "Only the household owner can remove members");
  if (body.memberId === user.id) return apiError(400, "Owner cannot remove themselves");

  await removeHouseholdMember(body.memberId, household.id, env);

  void auditAction({
    userId:       user.id,
    action:       "household.member_removed",
    resourceType: "household",
    resourceId:   household.id,
    success:      true,
    metadata:     { removed_member_id: body.memberId },
  });

  return NextResponse.json({ ok: true });
}
