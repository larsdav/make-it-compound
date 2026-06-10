import { create } from "zustand";

/** Onboarding wizard progress. In-memory only — the server's
 *  `onboarding_completed_at` (via /api/mobile/boot) is the durable flag;
 *  POST /api/onboarding/complete sets it. */

export type OnboardingStep = "welcome" | "connect-bank" | "build-budget" | "complete";

interface OnboardingState {
  step: OnboardingStep;
  /** Set true after Plaid Link succeeds so build-budget can show accounts. */
  bankConnected: boolean;
  /** Terms checkbox on the welcome step — POST /api/onboarding/complete
   *  requires it the first time (legal acceptance is recorded inline). */
  acceptedTerms: boolean;
  /** Budget categories targeted in the build-budget step (for the recap). */
  budgetCategoryCount: number;
  setStep: (step: OnboardingStep) => void;
  setBankConnected: (connected: boolean) => void;
  setAcceptedTerms: (accepted: boolean) => void;
  setBudgetCategoryCount: (count: number) => void;
  reset: () => void;
}

export const useOnboardingStore = create<OnboardingState>((set) => ({
  step: "welcome",
  bankConnected: false,
  acceptedTerms: false,
  budgetCategoryCount: 0,
  setStep: (step) => set({ step }),
  setBankConnected: (bankConnected) => set({ bankConnected }),
  setAcceptedTerms: (acceptedTerms) => set({ acceptedTerms }),
  setBudgetCategoryCount: (budgetCategoryCount) => set({ budgetCategoryCount }),
  reset: () =>
    set({ step: "welcome", bankConnected: false, acceptedTerms: false, budgetCategoryCount: 0 }),
}));
