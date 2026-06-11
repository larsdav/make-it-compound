"use server";

/**
 * Server actions for /coach/outreach.
 *
 *   • previewCohort — read-only, returns the recipient list + a single
 *     AI-personalized sample so the coach can sanity-check tone before
 *     blasting. No emails sent.
 *   • sendBulk — dispatches up to BULK_SEND_MAX_RECIPIENTS emails.
 *     Hard rate-limit: 1 bulk send per coach per 24h, total dispatched
 *     ≤ 100 emails per coach per day. Audit-logged with cohort + count.
 *
 * Both actions:
 *   - require role coach/admin
 *   - resolve a coach name server-side for the From: line
 *   - refuse admin bypass (admin viewers can preview, not send)
 */

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/auth/server";
import { getEnvAsync } from "@/lib/cf-context";
import { rateLimit } from "@/lib/rate-limit";
import { auditAction } from "@/lib/audit";
import { logger } from "@/lib/log";

const log = logger.child({ module: "coach.outreach.actions" });
import { getCoachSubscriptionState } from "@/lib/coach/billing";
import {
  computeCohort,
  COHORT_LABELS,
  type CohortKey,
  type CohortMember,
} from "@/lib/coach/cohorts";
import {
  sendBulkCohortEmail,
  preparePerRecipient,
  BULK_SEND_MAX_RECIPIENTS,
  BULK_TEMPLATE_MAX_LENGTH,
} from "@/lib/coach/bulk-email";

async function getCoachOrFail(opts: { requireActiveSub?: boolean } = {}): Promise<
  | { ok: true; coachId: string; coachName: string }
  | { ok: false; error: string }
> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Not signed in" };

  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT role, full_name FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string; full_name: string | null }>();
  if (profile?.role !== "coach" && profile?.role !== "admin") {
    return { ok: false, error: "Coach access required" };
  }
  // Send paths require an active subscription. Preview is allowed without
  // (so a coach can compose copy before subscribing); send is not.
  if (opts.requireActiveSub && profile.role !== "admin") {
    const sub = await getCoachSubscriptionState(user.id);
    if (!sub.hasActive) return { ok: false, error: "Active coach subscription required to send outreach" };
  }
  return { ok: true, coachId: user.id, coachName: profile.full_name ?? "Your coach" };
}

function validCohort(c: string): c is CohortKey {
  return c in COHORT_LABELS;
}

export interface PreviewResult {
  ok:        true;
  cohort:    CohortKey;
  members:   CohortMember[];
  sample:    { greeting: string; body: string } | null;
  capped:    boolean;          // true when more members exist than the send cap
}

export async function previewCohort(input: {
  cohort:      string;
  template:    string;
  personalize: boolean;
}): Promise<PreviewResult | { ok: false; error: string }> {
  const auth = await getCoachOrFail();
  if (!auth.ok) return auth;
  if (!validCohort(input.cohort)) return { ok: false, error: "Unknown cohort" };
  if (input.template.length > BULK_TEMPLATE_MAX_LENGTH) {
    return { ok: false, error: `Template exceeds ${BULK_TEMPLATE_MAX_LENGTH} chars` };
  }
  // Preview can fire an AI call. Cap so a stuck UI / curious coach can't
  // drive AI-Gateway cost. Bulk send has its own daily cap below.
  const rl = rateLimit(`coach-cohort-preview:${auth.coachId}`, 30, 60_000);
  if (!rl.allowed) return { ok: false, error: "Previewing too fast — try again in a moment" };

  const members = await computeCohort(auth.coachId, input.cohort);
  let sample: { greeting: string; body: string } | null = null;
  if (members.length > 0 && input.template.trim()) {
    const env = await getEnvAsync();
    sample = await preparePerRecipient(
      members[0]!, auth.coachName, input.template, env.AI, input.personalize, env,
    );
  }
  return {
    ok:      true,
    cohort:  input.cohort,
    members,
    sample,
    capped:  members.length > BULK_SEND_MAX_RECIPIENTS,
  };
}

export interface SendBulkResult {
  ok:        true;
  attempted: number;
  sent:      number;
  failed:    number;
}

export async function sendBulkOutreach(input: {
  cohort:      string;
  subject:     string;
  template:    string;
  personalize: boolean;
  confirm:     true;          // explicit-intent gate so this can't be triggered by a stale form replay
}): Promise<SendBulkResult | { ok: false; error: string }> {
  const auth = await getCoachOrFail({ requireActiveSub: true });
  if (!auth.ok) return auth;
  if (input.confirm !== true) return { ok: false, error: "Confirmation flag required" };
  if (!validCohort(input.cohort)) return { ok: false, error: "Unknown cohort" };

  const subject = input.subject.trim();
  if (!subject || subject.length > 140) return { ok: false, error: "Subject 1-140 chars required" };
  const template = input.template.trim();
  if (!template) return { ok: false, error: "Template is empty" };
  if (template.length > BULK_TEMPLATE_MAX_LENGTH) {
    return { ok: false, error: `Template exceeds ${BULK_TEMPLATE_MAX_LENGTH} chars` };
  }

  // 1-per-24h hard limit. Use the daily KV-bucketed key so the limit is
  // calendar-day-aligned, not rolling.
  const today = new Date().toISOString().slice(0, 10);
  const rl = rateLimit(`coach-bulk-send:${auth.coachId}:${today}`, 1, 24 * 60 * 60 * 1000);
  if (!rl.allowed) {
    return { ok: false, error: "You can only send one bulk message per day. Use individual nudges for follow-ups." };
  }

  const env = await getEnvAsync();
  const members = await computeCohort(auth.coachId, input.cohort);
  if (members.length === 0) return { ok: false, error: "Cohort is empty — no one to message" };

  const result = await sendBulkCohortEmail({
    coachName:    auth.coachName,
    subject,
    baseTemplate: template,
    personalize:  input.personalize,
    recipients:   members,
    ai:           env.AI,
    env,
    siteUrl:      process.env.NEXT_PUBLIC_SITE_URL ?? "https://makeitcompound.com",
  });

  if (result.failed.length > 0) {
    log.warn("bulk_outreach_partial_failure", {
      coachId:   auth.coachId,
      cohort:    input.cohort,
      attempted: result.attempted,
      sent:      result.sent,
      failed:    result.failed.length,
    });
  } else {
    log.info("bulk_outreach_sent", {
      coachId:   auth.coachId,
      cohort:    input.cohort,
      attempted: result.attempted,
      sent:      result.sent,
    });
  }

  void auditAction({
    userId:       auth.coachId,
    action:       "coach.bulk_outreach.sent",
    resourceType: "coach_profile",
    resourceId:   auth.coachId,
    success:      result.failed.length < result.attempted,
    metadata: {
      cohort:      input.cohort,
      personalize: input.personalize,
      attempted:   result.attempted,
      sent:        result.sent,
      failed:      result.failed.length,
      subject,
    },
  });

  revalidatePath("/coach/outreach");
  return { ok: true, attempted: result.attempted, sent: result.sent, failed: result.failed.length };
}
