// Barrel export for all shared DB mutation helpers.
// Import from here to use the shared SQL helpers in Server Actions and API routes.

export { dbSaveOnboardingAnswers } from "./onboarding";

export { dbSubmitTestimonial } from "./testimonials";
export type { SubmitTestimonialResult } from "./testimonials";

export {
  wrappedShareSnapshotSchema,
  deriveWrappedSuperlatives,
  buildWrappedShareSnapshot,
  generateWrappedShareToken,
  wrappedShareUrl,
  getActiveWrappedShare,
  createWrappedShare,
  revokeWrappedShare,
  loadPublicWrappedSnapshot,
} from "./wrapped-share";
export type {
  WrappedShareSnapshot,
  WrappedShareRecord,
  CreateWrappedShareResult,
} from "./wrapped-share";

export {
  PLANNED_EVENT_CAP,
  plannedEventCreateSchema,
  dbCreatePlannedEvent,
  dbDeletePlannedEvent,
} from "./planned-events";
export type {
  PlannedEventCreateInput,
  CreatePlannedEventResult,
  DeletePlannedEventResult,
} from "./planned-events";

export {
  dbCreateAccount,
  dbRenameAccount,
  dbUpdateAccount,
  dbDeleteAccount,
  dbDeleteAccountTransactions,
  dbDetachPlaidAccountToManual,
} from "./accounts";
export type { AccountData } from "./accounts";

export {
  dbCreateManualTransaction,
  dbUpdateManualTransactionFields,
  dbBulkCategorize,
  dbBulkDelete,
  dbBulkSetExcludedFromRate,
} from "./transactions";

export {
  canLearnRule,
  dbLearnCategoryRuleAndBackApply,
} from "./category-rule-learn";
export type { RuleLearnSource } from "./category-rule-learn";

export {
  dbUpdateCategory,
  dbArchiveCategory,
} from "./categories";

export {
  prepareRuleInput,
  dbCreateCategoryRule,
  dbDeleteCategoryRule,
} from "./category-rules";
export type { CategoryRuleData, PrepareRuleResult } from "./category-rules";

export {
  dbUpsertBudget,
  dbUpsertBudgets,
  dbCopyLastMonthBudget,
  dbCoverFromCategory,
  dbDeleteBudget,
} from "./budgets";

export {
  dbSetCategoryTarget,
  dbRemoveCategoryTarget,
} from "./category-targets";
export type { CategoryTargetData } from "./category-targets";

export {
  dbApplyRoundupToGoal,
  dbCreateGoal,
  dbUpdateGoal,
  dbDeleteGoal,
} from "./goals";

export { dbCreateDebt } from "./debts";

export {
  dbCreateHsaReimbursable,
  dbUpdateHsaReimbursable,
  dbSetHsaReimbursableStatus,
  dbDeleteHsaReimbursable,
} from "./hsa";
export type { HsaReimbursableRow } from "./hsa";

export {
  dbUpsertNetWorthSnapshot,
} from "./net-worth";

export {
  dbGetHomeValueLink,
  dbGetHomeValueAddress,
  dbInsertHomeValueEstimate,
  dbLinkHomeValue,
  dbApplyHomeValueRefresh,
  dbSetHomeValueAutoSync,
  dbSetHomeValueManualOverride,
  dbGetLatestHomeValueEstimate,
  dbDetachHomeValue,
} from "./home-value";
export type { HomeValueLinkRow, HomeValueEstimateSource } from "./home-value";

export {
  dbGetPaySchedule,
  dbUpsertPaySchedule,
  dbDeletePaySchedule,
} from "./pay-schedules";
export type { PayScheduleRow } from "./pay-schedules";

export {
  dbSendCoachMessage,
  dbMarkThreadRead,
} from "./coach-messages";
export type { SendCoachMessageInput, SendCoachMessageResult } from "./coach-messages";

export {
  dbSaveCoachService,
  dbListCoachServices,
  dbArchiveCoachService,
  dbIssueCoachInvoice,
  dbSendCoachInvoice,
  dbMarkInvoicePaid,
  dbVoidCoachInvoice,
  dbListCoachInvoices,
  dbGetClientInvoice,
  dbListClientInvoices,
} from "./coach-payments";
export type {
  CoachPaymentResult,
  SaveCoachServiceInput,
  IssueCoachInvoiceInput,
} from "./coach-payments";
