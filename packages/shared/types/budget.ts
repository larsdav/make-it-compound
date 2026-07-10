/**
 * Budget / goals / debts / wealth wire types — re-exported from the
 * repo-root `schemas/api/responses.ts` single source of truth.
 */

export type {
  BudgetRowResponse as BudgetRow,
  BudgetsResponse,
  // Category sinking-fund targets — 2026-06-12 parity fix
  CategoryTargetResponse,
  CategoryTargetsResponse,
  // Interest paid — 2026-06-12 parity fix
  InterestKindWire,
  InterestAccountResponse,
  InterestSummaryResponse,
  GoalType,
  GoalResponse as Goal,
  GoalsResponse,
  GoalDetailResponse,
  GoalContributionResponse,
  GoalProjectionResponse,
  DebtPayoffStrategy,
  DebtResponse as Debt,
  DebtsResponse,
  DebtDetailResponse,
  DebtPaymentResponse,
  WealthBuildingResponse,
  // Merchant auto-categorization overrides — 2026-06-18
  MerchantAutomapEntryResponse,
  MerchantAutomapResponse,
  PayFrequency,
  PayScheduleResponse,
  PayScheduleGetResponse,
  BillsResponse,
  MonthlyReportResponse,
  MonthlyReportListItem,
  MonthlyReportsListResponse,
  // Compound Wrapped (growth WS-14) — 2026-07-09 mobile screen + share link
  AnnualWrappedResponse,
  WrappedShareWire,
  WrappedShareStateResponse,
  WrappedShareRevokeResponse,
  NetWorthMilestoneResponse,
  NetWorthSnapshotsResponse,
  // Home-value (AVM) property valuation — 2026-06-24
  HomeValueEstimateResponse,
  HomeValueLinkResponse,
  SpendingInsightResponse as SpendingInsight,
  SpendingInsightsResponse,
  MobileDashboardAccount,
  MobileDashboardResponse,
  // Budget methods (Plan Ahead) — Sprint 1, 2026-06-11
  BudgetMethodWire,
  BudgetSetupStatusWire,
  DetectedFixedBillResponse,
  DetectedFixedBillsResponse,
  DaytodayAverageResponse,
  OnboardingSummaryResponse,
  ClientBudgetSummaryResponse,
  ClientBudgetSetupResponse,
  SetupNudgeResponse,
  SessionPrepResponse,
  // Budget methods (coach methodology + zero-based) — Sprint 2, 2026-06-11
  ClientZeroBasedSummaryResponse,
  CoachMethodologySettingsResponse,
  ClientBudgetMethodUpdateResponse,
  MethodPickerResponse,
  ZeroBasedSetupStateResponse,
  ZeroBasedSummaryResponse,
  // Budget methods (50/30/20 + method-aware AI) — Sprint 3, 2026-06-11
  FiftyThirtyTwentyBucketWire,
  ClientFiftyThirtyTwentySummaryResponse,
  FiftyThirtyTwentySetupStateResponse,
  FiftyThirtyTwentySummaryResponse,
  // Budget methods (custom coach-defined) — Sprint 4, 2026-06-11
  CustomTargetTypeWire,
  CustomColorRampWire,
  CustomMappingSourceWire,
  CustomTemplateBucketWire,
  ClientCustomSummaryResponse,
  CoachCustomTemplateResponse,
  CustomSetupStateResponse,
  CustomSummaryResponse,
  // Budget methods (customer-initiated method change) — Sprint 5, 2026-06-11
  BudgetMethodSettingsResponse,
  // Method-aware page surfaces — 2026-06-12
  MethodLensResponse,
  BudgetMethodChangeResponse,
  BudgetMethodInitializeResponse,
  BudgetMethodRestoreResponse,
  BudgetMethodRestorableResponse,
  // Budget methods (Pay Yourself First) — Sprint 6, 2026-06-12
  PayYourselfFirstTargetTypeWire,
  PayYourselfFirstTransferStatusWire,
  ClientPayYourselfFirstSummaryResponse,
  PayYourselfFirstSetupStateResponse,
  PayYourselfFirstSummaryResponse,
  // Budget targets editor (Gap 13) — 2026-06-12
  BudgetTargetsStateResponse,
  ZeroBasedCategoryDeleteResponse,
  // Budget methods (Envelope) — Sprint 7, 2026-06-12
  EnvelopeSetupStateResponse,
  EnvelopeSummaryResponse,
  ClientEnvelopeSummaryResponse,
  // Ledger-category→bucket links (single-dropdown unification) — 2026-06-12
  MethodLinksResponse,
  MethodLinkSaveResponse,
  // Bucket → goal/debt links (migration 0099) — 2026-06-12
  MethodBucketLinkedTargetWire,
  MethodBucketLinkSaveResponse,
  // Progress surface (growth) — 2026-07-09 mobile screen (weekly health
  // score, streaks, badge shelf, wins) + dashboard checklist/round-up cards.
  ProgressResponse,
  GettingStartedResponse,
  RoundupResponse,
} from "../../../schemas/api/responses";

/** Budget envelope status used by BudgetProgressBar + getBudgetStatus().
 *  Thresholds: <75% under, 75–99% warning, ≥100% over. */
export type BudgetStatus = "under" | "warning" | "over";
