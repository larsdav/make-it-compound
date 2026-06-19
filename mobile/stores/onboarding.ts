import { create } from "zustand";

/** Onboarding wizard progress. In-memory only — the server's
 *  `onboarding_completed_at` (via /api/mobile/boot) is the durable flag;
 *  POST /api/onboarding/complete sets it. Budget-method setup state is
 *  likewise server-owned (budget_setup via GET /api/budget-method). */

export type OnboardingStep = "welcome" | "profile" | "connect-bank" | "method" | "complete";

interface OnboardingState {
  step: OnboardingStep;
  /** Set true after Plaid Link succeeds so later steps can show accounts. */
  bankConnected: boolean;
  /** Terms checkbox on the welcome step — POST /api/onboarding/complete
   *  requires it the first time (legal acceptance is recorded inline). */
  acceptedTerms: boolean;
  /** Display name of the chosen budget method (for the completion recap). */
  methodName: string | null;
  setStep: (step: OnboardingStep) => void;
  setBankConnected: (connected: boolean) => void;
  setAcceptedTerms: (accepted: boolean) => void;
  setMethodName: (name: string | null) => void;
  reset: () => void;
}

export const useOnboardingStore = create<OnboardingState>((set) => ({
  step: "welcome",
  bankConnected: false,
  acceptedTerms: false,
  methodName: null,
  setStep: (step) => set({ step }),
  setBankConnected: (bankConnected) => set({ bankConnected }),
  setAcceptedTerms: (acceptedTerms) => set({ acceptedTerms }),
  setMethodName: (methodName) => set({ methodName }),
  reset: () =>
    set({ step: "welcome", bankConnected: false, acceptedTerms: false, methodName: null }),
}));
