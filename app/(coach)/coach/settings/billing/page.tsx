import { redirect } from "next/navigation";

/**
 * Deep-link alias for the billing tab (linked from client panels + the payments
 * plan-tier gate). Forwards `?upgrade=` so the billing tab can show the matching
 * upsell (e.g. `upgrade=payments` when a non-Pro coach hits the payments gate).
 */
export default async function CoachBillingRedirect({
  searchParams,
}: {
  searchParams: Promise<{ upgrade?: string }>;
}) {
  const { upgrade } = await searchParams;
  const suffix = upgrade ? `&upgrade=${encodeURIComponent(upgrade)}` : "";
  redirect(`/coach/settings?tab=billing${suffix}`);
}
