"use client";

/**
 * Sponsored-seat toggle for a single client (coach client detail aside).
 *
 * Shows whether this client's consumer subscription is covered by the
 * coach's plan, the seat meter (used / included, overage note), and a
 * sponsor / stop-sponsoring action. Mutations go through the Server Actions
 * in sponsorship.actions.ts (the REST mirror serves mobile).
 */

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  sponsorClientAction,
  revokeSponsorshipAction,
} from "@/app/(coach)/coach/clients/[id]/sponsorship.actions";
import type { CoachSeatUsageResponse } from "@/schemas/api/responses";

interface Props {
  customerId:       string;
  initialSponsored: boolean;
  initialUsage:     CoachSeatUsageResponse;
  readOnly:         boolean;
}

export default function SponsorshipPanel({ customerId, initialSponsored, initialUsage, readOnly }: Props) {
  const router = useRouter();
  const [sponsored, setSponsored] = useState(initialSponsored);
  const [pending, startTransition] = useTransition();
  const usage = initialUsage;

  const overWouldBill = !sponsored && usage.activeSeats + 1 > usage.includedSeats;

  function toggle() {
    startTransition(async () => {
      const action = sponsored ? revokeSponsorshipAction : sponsorClientAction;
      const res = await action({ customerId });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setSponsored(!sponsored);
      toast.success(
        sponsored
          ? "Sponsorship ended. They keep access for 14 days."
          : "Seat sponsored — this client's subscription is now covered by your plan.",
      );
      router.refresh();
    });
  }

  return (
    <section className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200 dark:border-white/8 p-5">
      <header className="flex items-center justify-between mb-2">
        <h3 className="text-sm font-bold text-brand-black dark:text-ink-50">Sponsored seat</h3>
        <span
          className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
            sponsored
              ? "bg-emerald-100 text-emerald-800 dark:bg-pine-deep/30 dark:text-emerald-300"
              : "bg-stone-100 text-gray-600 dark:bg-ink-750 dark:text-ink-50/70"
          }`}
        >
          {sponsored ? "Covered by you" : "Client pays"}
        </span>
      </header>

      <p className="text-xs text-gray-500 dark:text-ink-50/65 leading-relaxed mb-3">
        {sponsored
          ? "This client's Compound subscription is covered by your plan. Ending the sponsorship gives them a 14-day grace period."
          : "Cover this client's Compound subscription with one of your plan's seats — they'll never see a bill."}
      </p>

      <p className="text-xs text-gray-500 dark:text-ink-50/65 mb-3">
        Seats used: <strong className="text-brand-black dark:text-ink-50">{usage.activeSeats}</strong> of{" "}
        {usage.includedSeats} included
        {usage.overageSeats > 0 && (
          <> · {usage.overageSeats} extra at ${usage.overageUnitUsd}/mo each</>
        )}
      </p>

      {overWouldBill && (
        <p className="text-xs text-amber-700 dark:text-gold-light bg-amber-50 dark:bg-ink-750 border border-amber-200 dark:border-white/5 rounded-lg px-3 py-2 mb-3">
          Your included seats are full — sponsoring this client adds a seat at ${usage.overageUnitUsd}/mo to your subscription.
        </p>
      )}

      {!readOnly && (
        <button
          type="button"
          onClick={toggle}
          disabled={pending || (!sponsored && !usage.canSponsorMore)}
          className={`w-full min-h-[44px] rounded-xl text-sm font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
            sponsored
              ? "border border-stone-300 dark:border-white/10 text-gray-700 dark:text-ink-50/80 hover:bg-stone-50 dark:hover:bg-ink-750"
              : "bg-brand-green dark:bg-pine-deep text-white hover:bg-emerald-800 dark:hover:bg-evergreen"
          }`}
        >
          {pending ? "Saving…" : sponsored ? "Stop sponsoring" : "Sponsor this client"}
        </button>
      )}
    </section>
  );
}
