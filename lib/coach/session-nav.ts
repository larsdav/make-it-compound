/**
 * Live session mode — shared constants (2026-06-12).
 *
 * Screens a coach may direct a connected client to during a call. Keep
 * additions deliberate — never settings/billing/security (those are the
 * client's private space). Imported by both the server action
 * (session-nav.actions.ts) and the coach UI (SessionNavBar).
 */

export const SESSION_NAV_TARGETS = [
  { path: "/app",              label: "Dashboard" },
  { path: "/app/budget",       label: "Budget" },
  { path: "/app/transactions", label: "Transactions" },
  { path: "/app/goals",        label: "Goals & Debts" },
  { path: "/app/bills",        label: "Bills" },
  { path: "/app/reports",      label: "Reports" },
  { path: "/app/analytics",    label: "Analytics" },
  { path: "/app/forecast",     label: "Forecast" },
] as const;

export type SessionNavTarget = (typeof SESSION_NAV_TARGETS)[number];
