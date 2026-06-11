/**
 * Budget / goals / debts / wealth wire types — re-exported from the
 * repo-root `schemas/api/responses.ts` single source of truth.
 */

export type {
  BudgetRowResponse as BudgetRow,
  BudgetsResponse,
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
  PayFrequency,
  PayScheduleResponse,
  PayScheduleGetResponse,
  BillsResponse,
  MonthlyReportResponse,
  MonthlyReportListItem,
  MonthlyReportsListResponse,
  NetWorthMilestoneResponse,
  NetWorthSnapshotsResponse,
  SpendingInsightResponse as SpendingInsight,
  SpendingInsightsResponse,
  MobileDashboardAccount,
  MobileDashboardResponse,
} from "../../../schemas/api/responses";

/** Budget envelope status used by BudgetProgressBar + getBudgetStatus().
 *  Thresholds: <75% under, 75–99% warning, ≥100% over. */
export type BudgetStatus = "under" | "warning" | "over";
