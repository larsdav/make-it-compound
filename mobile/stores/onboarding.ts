import { create } from "zustand";

/** Onboarding wizard progress. In-memory only — the server's
 *  `onboarding_completed_at` (via /api/mobile/boot) is the durable flag;
 *  POST /api/onboarding/complete sets it. */

export type OnboardingStep = "welcome" | "connect-bank" | "build-budget" | "complete";

interface OnboardingState {
  step: OnboardingStep;
  /** Set true after Plaid Link succeeds so build-budget can show accounts. */
  bankConnected: boolean;
  setStep: (step: OnboardingStep) => void;
  setBankConnected: (connected: boolean) => void;
  reset: () => void;
}

export const useOnboardingStore = create<OnboardingState>((set) => ({
  step: "welcome",
  bankConnected: false,
  setStep: (step) => set({ step }),
  setBankConnected: (bankConnected) => set({ bankConnected }),
  reset: () => set({ step: "welcome", bankConnected: false }),
}));
