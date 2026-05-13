"use client";

declare global {
  interface Window {
    gtag?: (...args: unknown[]) => void;
  }
}

export default function LeadMagnetForm() {
  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    window.gtag?.("event", "lead_magnet_download", {
      event_category: "engagement",
      event_label: "family_budget_kit",
    });
  }

  return (
    <form className="space-y-3" onSubmit={handleSubmit}>
      <div>
        <label
          htmlFor="first-name"
          className="block text-xs font-semibold text-brand-black uppercase tracking-wider mb-1.5"
        >
          First name
        </label>
        <input
          id="first-name"
          name="first_name"
          type="text"
          placeholder="Sarah"
          autoComplete="given-name"
          className="w-full px-4 py-3 rounded-xl border border-stone-200 text-brand-black placeholder:text-slate-400 text-sm focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent"
        />
      </div>
      <div>
        <label
          htmlFor="email"
          className="block text-xs font-semibold text-brand-black uppercase tracking-wider mb-1.5"
        >
          Email address
        </label>
        <input
          id="email"
          name="email"
          type="email"
          placeholder="sarah@example.com"
          autoComplete="email"
          className="w-full px-4 py-3 rounded-xl border border-stone-200 text-brand-black placeholder:text-slate-400 text-sm focus:outline-none focus:ring-2 focus:ring-brand-green focus:border-transparent"
        />
      </div>
      <button
        type="submit"
        className="w-full bg-brand-gold text-brand-black font-bold py-3.5 px-6 rounded-xl hover:bg-amber-400 transition-colors text-sm"
      >
        Send Me the Kit →
      </button>
    </form>
  );
}
