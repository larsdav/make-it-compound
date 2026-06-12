/**
 * Method dispatch for the AI summary generators. Feature code never imports
 * a method folder directly — it calls the public API in index.ts, which
 * resolves the client's budget method and routes here.
 *
 * Adding a new budget method = adding a folder with the four standard
 * generators and registering it below. All six methods are registered as of
 * Sprint 7 (envelope); a method without a registered generator raises
 * MethodNotImplementedError — surfaces show their generic "Unable to
 * generate" state, never a raw error.
 */

import type { CompoundEnv } from "@/lib/db/env";
import type { InsightInput } from "@/lib/ai/insights";
import type { BudgetMethod } from "@/lib/budget-methods/types";
import type {
  AnomalySignal,
  ReengagementCopy,
  SessionPrepArgs,
  SessionPrepData,
  SpendingSummaryData,
} from "@/lib/ai/summaries/shared/types";

import * as planAheadSessionPrep from "@/lib/ai/summaries/plan-ahead/session-prep";
import * as planAheadSpendingSummary from "@/lib/ai/summaries/plan-ahead/spending-summary";
import * as planAheadAnomaly from "@/lib/ai/summaries/plan-ahead/anomaly-narration";
import * as planAheadReengage from "@/lib/ai/summaries/plan-ahead/re-engagement";
import * as zeroBasedSessionPrep from "@/lib/ai/summaries/zero-based/session-prep";
import * as zeroBasedSpendingSummary from "@/lib/ai/summaries/zero-based/spending-summary";
import * as zeroBasedAnomaly from "@/lib/ai/summaries/zero-based/anomaly-narration";
import * as zeroBasedReengage from "@/lib/ai/summaries/zero-based/re-engagement";
import * as fttSessionPrep from "@/lib/ai/summaries/fifty-thirty-twenty/session-prep";
import * as fttSpendingSummary from "@/lib/ai/summaries/fifty-thirty-twenty/spending-summary";
import * as fttAnomaly from "@/lib/ai/summaries/fifty-thirty-twenty/anomaly-narration";
import * as fttReengage from "@/lib/ai/summaries/fifty-thirty-twenty/re-engagement";
import * as customSessionPrep from "@/lib/ai/summaries/custom/session-prep";
import * as customSpendingSummary from "@/lib/ai/summaries/custom/spending-summary";
import * as customAnomaly from "@/lib/ai/summaries/custom/anomaly-narration";
import * as customReengage from "@/lib/ai/summaries/custom/re-engagement";
import * as pyfSessionPrep from "@/lib/ai/summaries/pay-yourself-first/session-prep";
import * as pyfSpendingSummary from "@/lib/ai/summaries/pay-yourself-first/spending-summary";
import * as pyfAnomaly from "@/lib/ai/summaries/pay-yourself-first/anomaly-narration";
import * as pyfReengage from "@/lib/ai/summaries/pay-yourself-first/re-engagement";
import * as envelopeSessionPrep from "@/lib/ai/summaries/envelope/session-prep";
import * as envelopeSpendingSummary from "@/lib/ai/summaries/envelope/spending-summary";
import * as envelopeAnomaly from "@/lib/ai/summaries/envelope/anomaly-narration";
import * as envelopeReengage from "@/lib/ai/summaries/envelope/re-engagement";

export type SummaryKind =
  | "session-prep"
  | "spending-summary"
  | "anomaly-narration"
  | "re-engagement";

export class MethodNotImplementedError extends Error {
  constructor(
    public readonly kind: SummaryKind,
    public readonly method: BudgetMethod,
  ) {
    super(`No ${kind} generator implemented for budget method '${method}'`);
    this.name = "MethodNotImplementedError";
  }
}

interface MethodGenerators {
  sessionPrep:      (env: CompoundEnv, args: SessionPrepArgs) => Promise<SessionPrepData | null>;
  spendingSummary:  (env: CompoundEnv, userId: string, input: InsightInput) => Promise<SpendingSummaryData | null>;
  anomalyNarration: (env: CompoundEnv, signal: AnomalySignal) => Promise<string>;
  reengagement:     (env: CompoundEnv, userId: string) => Promise<ReengagementCopy>;
}

const REGISTRY: Partial<Record<BudgetMethod, MethodGenerators>> = {
  plan_ahead: {
    sessionPrep:      planAheadSessionPrep.generate,
    spendingSummary:  planAheadSpendingSummary.generate,
    anomalyNarration: planAheadAnomaly.generate,
    reengagement:     planAheadReengage.generate,
  },
  zero_based: {
    sessionPrep:      zeroBasedSessionPrep.generate,
    spendingSummary:  zeroBasedSpendingSummary.generate,
    anomalyNarration: zeroBasedAnomaly.generate,
    reengagement:     zeroBasedReengage.generate,
  },
  fifty_thirty_twenty: {
    sessionPrep:      fttSessionPrep.generate,
    spendingSummary:  fttSpendingSummary.generate,
    anomalyNarration: fttAnomaly.generate,
    reengagement:     fttReengage.generate,
  },
  custom: {
    sessionPrep:      customSessionPrep.generate,
    spendingSummary:  customSpendingSummary.generate,
    anomalyNarration: customAnomaly.generate,
    reengagement:     customReengage.generate,
  },
  pay_yourself_first: {
    sessionPrep:      pyfSessionPrep.generate,
    spendingSummary:  pyfSpendingSummary.generate,
    anomalyNarration: pyfAnomaly.generate,
    reengagement:     pyfReengage.generate,
  },
  envelope: {
    sessionPrep:      envelopeSessionPrep.generate,
    spendingSummary:  envelopeSpendingSummary.generate,
    anomalyNarration: envelopeAnomaly.generate,
    reengagement:     envelopeReengage.generate,
  },
};

export function generatorsFor(kind: SummaryKind, method: BudgetMethod): MethodGenerators {
  const generators = REGISTRY[method];
  if (!generators) throw new MethodNotImplementedError(kind, method);
  return generators;
}
