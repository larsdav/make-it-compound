import { redirect } from "next/navigation";

/**
 * Budget targets moved INLINE onto /app/budget (2026-06-12) — one place to
 * edit, right next to the numbers they drive. This route sticks around as a
 * redirect for old links and muscle memory; the editors themselves live in
 * components/budget/targets/.
 */
export default function BudgetTargetsSettingsPage() {
  redirect("/app/budget");
}
