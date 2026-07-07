"use client";

import { useState } from "react";
import Input from "@/components/ui/Input";
import Textarea from "@/components/ui/Textarea";
import Button from "@/components/ui/Button";
import Alert from "@/components/ui/Alert";
import { submitTestimonial } from "./actions";

const QUOTE_MAX = 400;

interface Props {
  /** Prefill from any existing (pending/rejected) submission. */
  initial: {
    quote: string;
    displayName: string;
    contextLabel: string;
    /** null = no submission yet. */
    status: "pending" | "approved" | "rejected" | null;
  };
}

/**
 * Testimonial submission form (growth WS-11). Approved stories are locked
 * from this side (the page renders the locked state instead of the form);
 * pending/rejected submissions are editable — resubmitting re-enters review.
 */
export default function ShareStoryForm({ initial }: Props) {
  const [quote, setQuote] = useState(initial.quote);
  const [displayName, setDisplayName] = useState(initial.displayName);
  const [contextLabel, setContextLabel] = useState(initial.contextLabel);
  const [consent, setConsent] = useState(false);
  const [status, setStatus] = useState<"idle" | "saving" | "done" | "error">("idle");
  const [errorMsg, setErrorMsg] = useState("");

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!consent) return;
    setStatus("saving");
    setErrorMsg("");
    try {
      const result = await submitTestimonial({
        quote: quote.trim(),
        displayName: displayName.trim(),
        ...(contextLabel.trim() ? { contextLabel: contextLabel.trim() } : {}),
        consent,
      });
      if (!result.ok) {
        setErrorMsg(result.error);
        setStatus("error");
        return;
      }
      setStatus("done");
    } catch {
      setErrorMsg("Couldn't reach the server. Check your connection and try again.");
      setStatus("error");
    }
  }

  if (status === "done") {
    return (
      <div className="bg-brand-green-light dark:bg-ink-750 border border-brand-green/20 dark:border-white/8 rounded-2xl p-6" role="status">
        <p className="font-semibold text-brand-black dark:text-ink-50 mb-1">Thank you 🎉</p>
        <p className="text-sm text-gray-600 dark:text-ink-50/70 leading-relaxed">
          Your story is in review. If we feature it, it&apos;ll appear on our homepage
          exactly as you wrote it — and you can come back here anytime to update it
          until then.
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      {initial.status === "pending" && (
        <Alert variant="info">
          Your earlier submission is still in review — saving again replaces it.
        </Alert>
      )}

      <div>
        <Textarea
          label="Your story"
          value={quote}
          onChange={(e) => setQuote(e.target.value.slice(0, QUOTE_MAX))}
          rows={5}
          required
          placeholder="What changed for you? A debt gone, a first real budget that stuck, the moment the numbers started moving the right way…"
          disabled={status === "saving"}
        />
        <p className="mt-1 text-xs text-gray-400 dark:text-ink-50/50 text-right">
          {quote.length}/{QUOTE_MAX}
        </p>
      </div>

      <Input
        label="Display name"
        value={displayName}
        onChange={(e) => setDisplayName(e.target.value)}
        required
        maxLength={60}
        placeholder="e.g. Sarah K."
        disabled={status === "saving"}
      />

      <Input
        label="One-line context (optional)"
        value={contextLabel}
        onChange={(e) => setContextLabel(e.target.value)}
        maxLength={80}
        placeholder="e.g. Paid off $8k of credit-card debt"
        disabled={status === "saving"}
      />

      <label className="flex items-start gap-2.5 cursor-pointer select-none">
        <input
          type="checkbox"
          checked={consent}
          onChange={(e) => setConsent(e.target.checked)}
          disabled={status === "saving"}
          className="mt-0.5 h-4 w-4 shrink-0 rounded border-stone-300 text-brand-green focus:ring-brand-green"
        />
        <span className="text-xs text-gray-500 dark:text-ink-50/65 leading-relaxed">
          I&apos;m happy for Make It Compound to publish this quote and display name on
          its website and marketing. I can withdraw this anytime by contacting support
          or deleting my account.
        </span>
      </label>

      {status === "error" && errorMsg && <Alert variant="danger">{errorMsg}</Alert>}

      <Button
        type="submit"
        variant="primary"
        loading={status === "saving"}
        disabled={!consent || quote.trim().length < 20 || displayName.trim().length < 2}
      >
        {status === "saving" ? "Sending…" : "Share my story"}
      </Button>
    </form>
  );
}
