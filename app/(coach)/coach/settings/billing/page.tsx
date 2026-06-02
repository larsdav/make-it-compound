import { redirect } from "next/navigation";

export default function CoachBillingRedirect() {
  redirect("/coach/settings?tab=billing");
}
