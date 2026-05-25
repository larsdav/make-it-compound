declare global {
  interface Window {
    gtag?: (...args: unknown[]) => void;
  }
}

const CTA_DESTINATIONS: Record<string, string> = {
  "/coaches/apply": "coach_apply",
  "/signup": "signup",
  "/pricing": "pricing",
  "/for-coaches": "for_coaches",
  "/free-budget-kit": "free_budget_kit",
  "/resources": "resources",
};

export function trackCtaClick(href: string, page?: string) {
  if (typeof window === "undefined" || !window.gtag) return;
  const ctaId = CTA_DESTINATIONS[href];
  if (!ctaId) return;
  window.gtag("event", "cta_click", {
    cta_id: ctaId,
    page: page ?? window.location.pathname,
  });
}
