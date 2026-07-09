"use client";

import { usePathname } from "next/navigation";
import { copy } from "@/lib/copy";

/** Marketing routes addressed to coaches — they get the coach-facing tagline. */
const COACH_ROUTE_PREFIXES = ["/coaches", "/for-coaches"];

/**
 * The footer's brand tagline line. Coach-perspective marketing routes show the
 * coach tagline; every other route keeps the customer tagline. Client component
 * so the shared marketing <Footer /> can stay a server component — usePathname
 * resolves correctly during static prerender, so each route bakes the right line.
 */
export default function FooterTagline() {
  const pathname = usePathname() ?? "";
  const isCoachRoute = COACH_ROUTE_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
  return (
    <p className="text-sm text-paper/80 italic mb-2">
      {isCoachRoute ? copy.taglineCoach : copy.tagline}
    </p>
  );
}
