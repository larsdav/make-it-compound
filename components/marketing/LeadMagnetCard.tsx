import Button from "@/components/ui/Button";

export default function LeadMagnetCard() {
  return (
    <div className="bg-brand-green rounded-2xl p-6 text-white sticky top-24">
      <p className="text-brand-gold font-bold text-xs uppercase tracking-widest mb-2">
        Free Download
      </p>
      <h3 className="text-lg font-bold leading-snug mb-3">
        The Family Budget Starter Kit
      </h3>
      <p className="text-white/75 text-sm leading-relaxed mb-4">
        The exact framework we use to help families take control of their money
        — budget template, debt planner, and savings tracker included.
      </p>
      <ul className="space-y-1.5 mb-5">
        {[
          "Zero-based budget template",
          "Monthly expense tracker",
          "Debt payoff planner",
          "Emergency fund tracker",
        ].map((item) => (
          <li key={item} className="flex items-start gap-2 text-xs text-white/80">
            <svg
              className="w-3.5 h-3.5 text-brand-gold shrink-0 mt-0.5"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2.5}
                d="M5 13l4 4L19 7"
              />
            </svg>
            {item}
          </li>
        ))}
      </ul>
      <Button href="/free-budget-kit" variant="primary" size="sm" className="w-full">
        Get the Free Kit
      </Button>
      <p className="text-white/40 text-xs mt-3 text-center">No spam. Unsubscribe any time.</p>
    </div>
  );
}
