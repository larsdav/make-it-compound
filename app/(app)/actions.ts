// Barrel for the (app) Server Actions, split by domain into ./_actions/* for
// maintainability (was a single 3265-line file). Each module under _actions/
// carries its own "use server" directive; this file only re-exports them so
// the ~40 existing `@/app/(app)/actions` import sites keep working unchanged.
// `export *` also re-exports the input types (GoalInput, DebtInput, etc.).
export * from "./_actions/profile";
export * from "./_actions/budget";
export * from "./_actions/goals";
export * from "./_actions/debts";
export * from "./_actions/accounts";
export * from "./_actions/home-value";
export * from "./_actions/transactions";
export * from "./_actions/categories";
export * from "./_actions/coach";
export * from "./_actions/recurring";
