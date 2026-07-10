import CoachOnboardingChecklist from "@/components/coach/CoachOnboardingChecklist";
import CoachSetupChecklist from "@/components/coach/CoachSetupChecklist";
import type { getCoachOnboardingChecklistState } from "@/lib/coach/onboarding";

type OnboardingState = Awaited<ReturnType<typeof getCoachOnboardingChecklistState>>;

interface Props {
  /** Post-approval onboarding state; null = completed/dismissed/legacy coach. */
  onboarding: OnboardingState;
  /** coach_profiles.avatar_r2_key, for the legacy profile-setup checklist. */
  avatarR2Key: string | null;
  /** coach_profiles.short_bio, for the legacy profile-setup checklist. */
  shortBio: string | null;
  /** Count of the coach's connected clients. */
  clientCount: number;
  /** The coach's MIC-XXXXXX code, passed through to CoachSetupChecklist. */
  connectionCode: string | null;
}

/**
 * Single decision point for which first-run checklist (if any) renders on
 * /coach: the post-approval onboarding checklist (Gap 10) takes precedence,
 * and the legacy profile-setup checklist resumes once that's
 * completed/dismissed — the two must never stack. Straight extraction of the
 * logic that previously lived inline in CoachDashboardPage; behavior is
 * unchanged.
 */
export default function CoachChecklist({ onboarding, avatarR2Key, shortBio, clientCount, connectionCode }: Props) {
  if (onboarding) {
    return (
      <CoachOnboardingChecklist
        stepMethodologySet={onboarding.progress.stepMethodologySet}
        stepCustomTemplateCreated={onboarding.progress.stepCustomTemplateCreated}
        stepFirstClientInvited={onboarding.progress.stepFirstClientInvited}
        stepFirstSessionNote={onboarding.progress.stepFirstSessionNote}
        customStepApplicable={onboarding.customStepApplicable}
        allDone={onboarding.allDone}
      />
    );
  }

  const hasPhoto   = !!avatarR2Key;
  const hasBio     = !!shortBio?.trim();
  const hasClients = clientCount > 0;
  // Hide the checklist only once every step is genuinely done.
  if (hasPhoto && hasBio && hasClients) return null;

  return (
    <CoachSetupChecklist
      hasPhoto={hasPhoto}
      hasBio={hasBio}
      hasClients={hasClients}
      connectionCode={connectionCode}
    />
  );
}
