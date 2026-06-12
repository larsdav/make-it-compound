/**
 * /api/method-links — ledger-category→bucket links (migration 0098), the
 * single-dropdown unification for the four mapping-based budget methods.
 *
 *   GET    — the budget's links for the resolved method:
 *            { method, links: [{ categoryId, targetId }] } (empty for
 *            non-mapping methods).
 *   POST   — create/overwrite a link. Body: { categoryId, targetId }. Also
 *            back-applies to the owner's current-month unmapped transactions
 *            of that category (INSERT OR IGNORE — manual/AI rows kept).
 *            Returns { saved: true, backApplied }.
 *   DELETE — remove a link. Body: { categoryId }.
 *
 * Household partner view (Gap 2): partners MAY manage links — same stance as
 * mapping writes (read-plus-categorize); rows persist under the budget
 * owner's user_id. The method is always the budget's RESOLVED method — the
 * client never names it (stable codes: method_not_mapping, target_not_found,
 * category_not_found).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { apiError, unauthorized, badRequest, serverError } from "@/lib/api-error";
import { auditAction } from "@/lib/audit";
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";
import { openWriteSession, flushBookmark } from "@/lib/db/server-session";
import { getMethodPageContext, framedMethod } from "@/lib/budget-methods/page-context";
import { listAssignableBuckets } from "@/lib/budget-methods/mapping";
import { getHouseholdReadScope } from "@/lib/household";
import { getCategoriesForScope } from "@/lib/categories-cache";
import {
  dbListCategoryLinks,
  dbUpsertCategoryLink,
  dbDeleteCategoryLink,
  dbBackApplyCategoryLink,
  type CategoryLinkMethod,
} from "@/lib/budget-methods/category-links";

const log = logger.child({ module: "api.method-links" });

const postSchema = z.object({
  categoryId: z.string().uuid(),
  /** envelope id / zero-based category id / custom snapshot bucket id /
   *  'needs'|'wants'|'savings' — validated against the live target list. */
  targetId:   z.string().min(1).max(128),
});

const deleteSchema = z.object({
  categoryId: z.string().uuid(),
});

function asMappingMethod(method: string | null): CategoryLinkMethod | null {
  return method === "zero_based" || method === "fifty_thirty_twenty" ||
         method === "custom" || method === "envelope"
    ? method
    : null;
}

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  try {
    const ctx = await getMethodPageContext(env, user.id);
    const method = asMappingMethod(framedMethod(ctx));
    if (!method) return NextResponse.json({ method: null, links: [] });
    const links = await dbListCategoryLinks(env.DB_CORE, ctx.budgetOwnerId, method);
    return NextResponse.json({ method, links });
  } catch (err) {
    log.error("list_failed", { userId: user.id, err });
    return serverError();
  }
}

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = postSchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const env = await getEnvAsync();
  try {
    const ctx = await getMethodPageContext(env, user.id);
    const method = asMappingMethod(framedMethod(ctx));
    if (!method) {
      return apiError(409, "This budget method has no transaction assignments", { code: "method_not_mapping" });
    }

    // Target must be live (soft-deleted/archived buckets can't take a link).
    const live = await listAssignableBuckets(env, ctx.budgetOwnerId, method);
    const target = live.find((b) => b.id === parsed.data.targetId);
    if (!target) {
      return apiError(404, "Bucket not found", { code: "target_not_found" });
    }

    // The ledger category must exist in the household's category scope
    // (archived rows included — a link to an archived category is inert,
    // not invalid).
    const scope = await getHouseholdReadScope(user.id, env);
    const categories = await getCategoriesForScope(scope.userIds, env);
    if (!categories.some((c) => c.id === parsed.data.categoryId)) {
      return apiError(404, "Category not found", { code: "category_not_found" });
    }

    const core = openWriteSession(env.DB_CORE);
    await dbUpsertCategoryLink(core, ctx.budgetOwnerId, method, parsed.data.categoryId, parsed.data.targetId);

    // Fill the rest of the month (best-effort — the link itself is saved).
    let backApplied: string[] = [];
    try {
      backApplied = await dbBackApplyCategoryLink(
        env, core, ctx.budgetOwnerId, method, parsed.data.categoryId, parsed.data.targetId,
      );
      if (backApplied.length > 0) {
        void import("@/lib/budget-methods/mapping")
          .then(({ refreshTransactionEmbeddings }) =>
            refreshTransactionEmbeddings(env, ctx.budgetOwnerId, backApplied))
          .catch((err) => log.warn("embedding_refresh_failed", { userId: user.id, err: String(err) }));
      }
    } catch (err) {
      log.warn("back_apply_failed", { userId: user.id, err: String(err) });
    }

    void auditAction({
      userId:       user.id,
      action:       "method_link.saved",
      resourceType: "method_category_link",
      resourceId:   parsed.data.categoryId,
      success:      true,
      metadata:     { method, targetId: parsed.data.targetId, backApplied: backApplied.length },
    });
    trackEvent(env, "method.category_link_created", {
      user_id: user.id, method, back_applied: backApplied.length,
    });
    await flushBookmark(core);
    return NextResponse.json({ saved: true, backApplied: backApplied.length });
  } catch (err) {
    log.error("save_failed", { userId: user.id, err });
    return serverError();
  }
}

export async function DELETE(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let raw: unknown;
  try { raw = await req.json(); } catch { return badRequest("Invalid JSON"); }
  const parsed = deleteSchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid body", parsed.error.flatten());

  const env = await getEnvAsync();
  try {
    const ctx = await getMethodPageContext(env, user.id);
    const method = asMappingMethod(framedMethod(ctx));
    if (!method) {
      return apiError(409, "This budget method has no transaction assignments", { code: "method_not_mapping" });
    }
    const core = openWriteSession(env.DB_CORE);
    await dbDeleteCategoryLink(core, ctx.budgetOwnerId, method, parsed.data.categoryId);
    void auditAction({
      userId:       user.id,
      action:       "method_link.deleted",
      resourceType: "method_category_link",
      resourceId:   parsed.data.categoryId,
      success:      true,
      metadata:     { method },
    });
    trackEvent(env, "method.category_link_removed", { user_id: user.id, method });
    await flushBookmark(core);
    return NextResponse.json({ deleted: true });
  } catch (err) {
    log.error("delete_failed", { userId: user.id, err });
    return serverError();
  }
}
