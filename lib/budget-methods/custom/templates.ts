/**
 * Custom method — coach template data layer (custom_method_templates +
 * custom_method_buckets, compound-core).
 *
 * One ACTIVE template per coach (partial unique index). Bucket ids are
 * STABLE across edits: the builder round-trips ids, and a save matches
 * incoming buckets to existing rows by id. Buckets removed from the payload
 * are soft-archived when any client mapping OR personalized target references
 * them ("Archived bucket" label downstream) and hard-deleted only when
 * nothing does — historical transaction mappings must always stay resolvable.
 * Removals that affect clients are surfaced to the coach first (409
 * `buckets_in_use` via removedBucketsInUse, Gap 11).
 *
 * Behavioral contract: specs/budget-methods.md (Sprint 4).
 */

import { z } from "zod";
import type { D1Queryable } from "@/lib/db/server-session";
import {
  CUSTOM_COLOR_RAMPS,
  CUSTOM_TARGET_TYPES,
  type CustomColorRamp,
  type CustomTargetType,
} from "@/lib/budget-methods/types";

// ── Validation (shared by the coach template route + the override route) ────

export const customBucketInputSchema = z.object({
  /** Present when editing an existing bucket — keeps the id stable so
   *  mappings and client targets stay attached. */
  id:                  z.string().uuid().optional(),
  name:                z.string().trim().min(1).max(60),
  description:         z.string().trim().max(500).optional(),
  target_type:         z.enum(CUSTOM_TARGET_TYPES),
  /** Cents when fixed_amount, integer 0–100 when percentage, absent when
   *  untargeted (cross-field rules enforced in validateTemplateInput). */
  target_value:        z.number().int().nonnegative().optional(),
  example_transactions: z.array(z.string().trim().min(1).max(120)).max(20).default([]),
  color_ramp:          z.enum(CUSTOM_COLOR_RAMPS),
  sort_order:          z.number().int().nonnegative(),
});

export const customTemplateInputSchema = z.object({
  name:        z.string().trim().min(1).max(80),
  description: z.string().trim().max(4000).default(""),
  is_active:   z.boolean().default(true),
  buckets:     z.array(customBucketInputSchema).min(2).max(20),
});

export type CustomBucketInput = z.infer<typeof customBucketInputSchema>;
export type CustomTemplateInput = z.infer<typeof customTemplateInputSchema>;

export interface TemplateValidationIssue {
  code: "too_few_buckets" | "duplicate_bucket_names" | "percentage_sum_exceeded" | "target_value_invalid";
  message: string;
}

/** Cross-field rules the zod shape can't express: unique names, percentage
 *  sum ≤ 100, target_value coherent with target_type. Returns [] when valid. */
export function validateTemplateInput(input: CustomTemplateInput): TemplateValidationIssue[] {
  const issues: TemplateValidationIssue[] = [];
  const names = input.buckets.map((b) => b.name.toLowerCase());
  if (new Set(names).size !== names.length) {
    issues.push({ code: "duplicate_bucket_names", message: "Every bucket needs a unique name" });
  }
  const pctSum = input.buckets
    .filter((b) => b.target_type === "percentage")
    .reduce((sum, b) => sum + (b.target_value ?? 0), 0);
  if (pctSum > 100) {
    issues.push({ code: "percentage_sum_exceeded", message: "Percentage buckets can't add up to more than 100" });
  }
  for (const b of input.buckets) {
    if (b.target_type === "untargeted" && b.target_value !== undefined) {
      issues.push({ code: "target_value_invalid", message: `"${b.name}" is untargeted but has a target value` });
    }
    if (b.target_type !== "untargeted" && (b.target_value === undefined || b.target_value <= 0)) {
      issues.push({ code: "target_value_invalid", message: `"${b.name}" needs a target value` });
    }
    if (b.target_type === "percentage" && (b.target_value ?? 0) > 100) {
      issues.push({ code: "target_value_invalid", message: `"${b.name}" can't target more than 100%` });
    }
  }
  return issues;
}

/** Non-blocking warnings surfaced to the coach in the builder. */
export function templateWarnings(input: CustomTemplateInput): string[] {
  const warnings: string[] = [];
  const noExamples = input.buckets.filter((b) => b.example_transactions.length === 0);
  if (noExamples.length > 0) {
    warnings.push(
      `Buckets without example transactions are harder to sort automatically: ${noExamples.map((b) => b.name).join(", ")}. Add at least 3 examples each.`,
    );
  }
  // Similar names confuse the AI mapper ("Savings" vs "Save"): warn when one
  // name contains the other, or they share a long common prefix (≥ 70% of the
  // shorter name, minimum 3 characters).
  const lower = input.buckets.map((b) => b.name.toLowerCase());
  for (let i = 0; i < lower.length; i++) {
    for (let j = i + 1; j < lower.length; j++) {
      const a = lower[i]!;
      const b = lower[j]!;
      let prefix = 0;
      while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
      const shorter = Math.min(a.length, b.length);
      const similar = a.includes(b) || b.includes(a)
        || (prefix >= 3 && prefix >= Math.ceil(shorter * 0.7));
      if (similar) {
        warnings.push(
          `"${input.buckets[i]!.name}" and "${input.buckets[j]!.name}" have similar names — automatic sorting may mix them up.`,
        );
      }
    }
  }
  return warnings;
}

// ── Rows ────────────────────────────────────────────────────────────────────

export interface CustomBucketRow {
  id: string;
  name: string;
  description: string | null;
  targetType: CustomTargetType;
  targetValue: number | null;
  exampleTransactions: string[];
  colorRamp: CustomColorRamp;
  sortOrder: number;
  isArchived: boolean;
}

export interface CustomTemplateRow {
  id: string;
  coachId: string;
  name: string;
  description: string | null;
  isActive: boolean;
  buckets: CustomBucketRow[];
  updatedAt: string;
}

function parseExamples(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function asRamp(raw: string): CustomColorRamp {
  return (CUSTOM_COLOR_RAMPS as readonly string[]).includes(raw) ? (raw as CustomColorRamp) : "gray";
}

/** The coach's single template (active or not), with buckets in sort order. */
export async function dbGetTemplateForCoach(
  db: D1Queryable,
  coachId: string,
): Promise<CustomTemplateRow | null> {
  const template = await db
    .prepare(
      `SELECT id, coach_id, name, description, is_active, updated_at
       FROM custom_method_templates WHERE coach_id = ?
       ORDER BY is_active DESC, updated_at DESC LIMIT 1`,
    )
    .bind(coachId)
    .first<{ id: string; coach_id: string; name: string; description: string | null; is_active: number; updated_at: string }>();
  if (!template) return null;

  const buckets = await dbListBuckets(db, template.id);
  return {
    id:          template.id,
    coachId:     template.coach_id,
    name:        template.name,
    description: template.description,
    isActive:    template.is_active === 1,
    buckets,
    updatedAt:   template.updated_at,
  };
}

export async function dbListBuckets(db: D1Queryable, templateId: string): Promise<CustomBucketRow[]> {
  const { results } = await db
    .prepare(
      `SELECT id, name, description, target_type, target_value, example_transactions,
              color_ramp, sort_order, is_archived
       FROM custom_method_buckets WHERE template_id = ?
       ORDER BY sort_order ASC, name ASC`,
    )
    .bind(templateId)
    .all<{
      id: string;
      name: string;
      description: string | null;
      target_type: CustomTargetType;
      target_value: number | null;
      example_transactions: string | null;
      color_ramp: string;
      sort_order: number;
      is_archived: number;
    }>();
  return (results ?? []).map((r) => ({
    id:                  r.id,
    name:                r.name,
    description:         r.description,
    targetType:          r.target_type,
    targetValue:         r.target_value,
    exampleTransactions: parseExamples(r.example_transactions),
    colorRamp:           asRamp(r.color_ramp),
    sortOrder:           r.sort_order,
    isArchived:          r.is_archived === 1,
  }));
}

/**
 * Upsert the coach's template + buckets in one D1 batch (atomic replace).
 * Existing buckets are matched by id (updated in place — keeps mappings and
 * client targets attached); payload buckets without an id are inserted;
 * existing buckets missing from the payload are soft-archived when any
 * mapping or client target references them, hard-deleted otherwise.
 */
export async function dbUpsertTemplate(
  db: D1Queryable,
  coachId: string,
  input: CustomTemplateInput,
): Promise<{ templateId: string }> {
  const existing = await dbGetTemplateForCoach(db, coachId);
  const templateId = existing?.id ?? crypto.randomUUID();

  const existingIds = new Set((existing?.buckets ?? []).map((b) => b.id));
  const incomingIds = new Set(input.buckets.map((b) => b.id).filter((id): id is string => !!id));
  const removedIds = [...existingIds].filter((id) => !incomingIds.has(id));

  // Removed buckets that any client still uses — transaction mappings OR
  // personalized budget targets (Gap 11) — are archived, never deleted:
  // historical mappings must stay resolvable and target rows must keep a
  // bucket to resolve against (bucket_id is app-enforced, no FK).
  const removedWithMappings = new Set<string>();
  if (removedIds.length > 0) {
    const ph = removedIds.map(() => "?").join(",");
    const [mappings, targets] = await Promise.all([
      db
        .prepare(`SELECT DISTINCT bucket_id FROM custom_method_mappings WHERE bucket_id IN (${ph})`)
        .bind(...removedIds)
        .all<{ bucket_id: string }>(),
      db
        .prepare(`SELECT DISTINCT bucket_id FROM custom_method_bucket_targets WHERE bucket_id IN (${ph})`)
        .bind(...removedIds)
        .all<{ bucket_id: string }>(),
    ]);
    for (const r of mappings.results ?? []) removedWithMappings.add(r.bucket_id);
    for (const r of targets.results ?? []) removedWithMappings.add(r.bucket_id);
  }

  const stmts = [
    db.prepare(
      `INSERT INTO custom_method_templates (id, coach_id, name, description, is_active)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name        = excluded.name,
         description = excluded.description,
         is_active   = excluded.is_active,
         updated_at  = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    ).bind(templateId, coachId, input.name, input.description || null, input.is_active ? 1 : 0),

    ...input.buckets.map((b) =>
      db.prepare(
        `INSERT INTO custom_method_buckets
           (id, template_id, name, description, target_type, target_value,
            example_transactions, color_ramp, sort_order, is_archived)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
         ON CONFLICT(id) DO UPDATE SET
           name                 = excluded.name,
           description          = excluded.description,
           target_type          = excluded.target_type,
           target_value         = excluded.target_value,
           example_transactions = excluded.example_transactions,
           color_ramp           = excluded.color_ramp,
           sort_order           = excluded.sort_order,
           is_archived          = 0,
           updated_at           = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
      ).bind(
        b.id ?? crypto.randomUUID(),
        templateId,
        b.name,
        b.description || null,
        b.target_type,
        b.target_type === "untargeted" ? null : b.target_value ?? null,
        JSON.stringify(b.example_transactions),
        b.color_ramp,
        b.sort_order,
      ),
    ),

    ...removedIds.map((id) =>
      removedWithMappings.has(id)
        ? db.prepare(
            `UPDATE custom_method_buckets
             SET is_archived = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
             WHERE id = ?`,
          ).bind(id)
        : db.prepare(`DELETE FROM custom_method_buckets WHERE id = ?`).bind(id),
    ),
  ];
  await db.batch(stmts);
  return { templateId };
}

export interface RemovedBucketUsage {
  id: string;
  name: string;
  /** Distinct clients with a personalized target and/or transaction
   *  mappings on this bucket. */
  clientCount: number;
}

/**
 * Which of the buckets a template save would REMOVE are still in active use
 * by clients (personalized targets or transaction mappings)? The route warns
 * the coach (409 `buckets_in_use`) before the first save attempt; an
 * acknowledged re-save proceeds and dbUpsertTemplate soft-archives them
 * (Gap 11). Buckets nobody uses return no entry — they hard-delete silently.
 */
export async function removedBucketsInUse(
  db: D1Queryable,
  existing: CustomTemplateRow | null,
  input: CustomTemplateInput,
): Promise<RemovedBucketUsage[]> {
  if (!existing) return [];
  const incomingIds = new Set(input.buckets.map((b) => b.id).filter((id): id is string => !!id));
  const removed = existing.buckets.filter((b) => !b.isArchived && !incomingIds.has(b.id));
  if (removed.length === 0) return [];

  const ph = removed.map(() => "?").join(",");
  const ids = removed.map((b) => b.id);
  const [mappings, targets] = await Promise.all([
    db
      .prepare(`SELECT DISTINCT bucket_id, user_id FROM custom_method_mappings WHERE bucket_id IN (${ph})`)
      .bind(...ids)
      .all<{ bucket_id: string; user_id: string }>(),
    db
      .prepare(`SELECT DISTINCT bucket_id, user_id FROM custom_method_bucket_targets WHERE bucket_id IN (${ph})`)
      .bind(...ids)
      .all<{ bucket_id: string; user_id: string }>(),
  ]);

  const clientsByBucket = new Map<string, Set<string>>();
  for (const r of [...(mappings.results ?? []), ...(targets.results ?? [])]) {
    let set = clientsByBucket.get(r.bucket_id);
    if (!set) clientsByBucket.set(r.bucket_id, (set = new Set()));
    set.add(r.user_id);
  }

  return removed
    .filter((b) => (clientsByBucket.get(b.id)?.size ?? 0) > 0)
    .map((b) => ({ id: b.id, name: b.name, clientCount: clientsByBucket.get(b.id)!.size }));
}
