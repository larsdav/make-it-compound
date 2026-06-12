/**
 * Method dispatch contract for the AI summary router: every implemented
 * budget method registers all four generators (all four as of Sprint 4);
 * unimplemented methods raise MethodNotImplementedError (surfaced as the
 * generic "Unable to generate" state, never a raw error).
 * See specs/budget-methods.md.
 */

import { generatorsFor, MethodNotImplementedError } from "@/lib/ai/summaries/router";
import { IMPLEMENTED_METHODS, type BudgetMethod } from "@/lib/budget-methods/types";

describe("summaries router", () => {
  it.each(IMPLEMENTED_METHODS)("registers all four generators for %s", (method) => {
    const generators = generatorsFor("session-prep", method);
    expect(typeof generators.sessionPrep).toBe("function");
    expect(typeof generators.spendingSummary).toBe("function");
    expect(typeof generators.anomalyNarration).toBe("function");
    expect(typeof generators.reengagement).toBe("function");
  });

  it("throws MethodNotImplementedError for a method without generators", () => {
    // No real method is unregistered as of Sprint 4 — exercise the error
    // path with a hypothetical future method the registry doesn't know.
    const future = "envelope_2030" as BudgetMethod;
    expect(() => generatorsFor("session-prep", future)).toThrow(MethodNotImplementedError);
    try {
      generatorsFor("re-engagement", future);
      fail("expected throw");
    } catch (err) {
      expect(err).toBeInstanceOf(MethodNotImplementedError);
      expect((err as MethodNotImplementedError).method).toBe(future);
      expect((err as MethodNotImplementedError).kind).toBe("re-engagement");
    }
  });
});
