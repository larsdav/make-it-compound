"use client";

/**
 * Ask Compound — client surface for POST /api/ask.
 *
 * Stateless Q&A: the last 5 exchanges live in component state only (nothing
 * persisted, no multi-turn history sent to the model). Answers are ALWAYS
 * rendered as plain text — model output never goes through HTML.
 */

import { useRef, useState } from "react";
import { SkeletonText } from "@/components/ui/skeleton";

interface Exchange {
  id: number;
  question: string;
  answer: string;
  /** Methodology-neutral name of the budget method the answer was framed
   *  with (method badge — CLAUDE.md rule for AI-generated UI). */
  methodName: string | null;
}

const SUGGESTIONS = [
  "How much do I have left in my budget this month?",
  "What are my top spending categories lately?",
  "How am I doing on my goals?",
  "What's my savings rate?",
];

const REQUEST_FAILED =
  "Something went wrong sending your question — check your connection and try again.";

const MAX_EXCHANGES = 5;

export default function AskClient() {
  const [draft, setDraft] = useState("");
  const [pendingQuestion, setPendingQuestion] = useState<string | null>(null);
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const endRef = useRef<HTMLDivElement>(null);
  const pending = pendingQuestion !== null;

  const ask = async (question: string) => {
    const trimmed = question.trim();
    if (!trimmed || pending) return;
    setPendingQuestion(trimmed);
    setDraft("");
    requestAnimationFrame(() => endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" }));
    let answer = REQUEST_FAILED;
    let methodName: string | null = null;
    try {
      const res = await fetch("/api/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: trimmed }),
      });
      if (res.status === 429) {
        answer = "You're asking faster than I can keep up — give it a minute and try again.";
      } else if (res.ok) {
        const body = (await res.json()) as { answer?: string; methodName?: string | null };
        if (typeof body.answer === "string" && body.answer) answer = body.answer;
        if (typeof body.methodName === "string" && body.methodName) methodName = body.methodName;
      }
    } catch {
      /* keep REQUEST_FAILED */
    }
    setExchanges((xs) => [...xs, { id: Date.now(), question: trimmed, answer, methodName }].slice(-MAX_EXCHANGES));
    setPendingQuestion(null);
    requestAnimationFrame(() => endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" }));
  };

  return (
    <div className="space-y-4">
      {exchanges.length === 0 && !pending ? (
        <div className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm p-5">
          <p className="text-sm text-gray-500 dark:text-ink-50/65">
            Ask a question about your own money — your data stays private and never leaves
            Compound. Try one of these:
          </p>
          <div className="mt-3 flex flex-col gap-2">
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => void ask(s)}
                className="text-left text-sm text-brand-green dark:text-mint rounded-xl border border-stone-200/70 dark:border-white/8 px-3 py-2.5 hover:bg-stone-50 dark:hover:bg-ink-750 transition-colors"
              >
                {s}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {exchanges.map((x) => (
            <div key={x.id} className="space-y-1.5">
              <div className="max-w-[85%] ml-auto w-fit rounded-2xl bg-brand-green dark:bg-pine-deep px-3.5 py-2">
                <p className="text-sm text-white">{x.question}</p>
              </div>
              <div className="max-w-[85%] w-fit rounded-2xl bg-white dark:bg-ink-800 border border-stone-200/70 dark:border-white/8 px-3.5 py-2">
                <p className="text-sm text-brand-black dark:text-ink-50 whitespace-pre-line">{x.answer}</p>
                {x.methodName && (
                  <p className="mt-1.5 text-[11px] font-medium text-gray-400 dark:text-ink-50/40">
                    Based on your {x.methodName} budget
                  </p>
                )}
              </div>
            </div>
          ))}
          {pendingQuestion !== null && (
            <div className="space-y-1.5">
              <div className="max-w-[85%] ml-auto w-fit rounded-2xl bg-brand-green dark:bg-pine-deep px-3.5 py-2">
                <p className="text-sm text-white">{pendingQuestion}</p>
              </div>
              <div className="max-w-[85%] w-2/3 rounded-2xl bg-white dark:bg-ink-800 border border-stone-200/70 dark:border-white/8 px-3.5 py-3">
                <SkeletonText className="w-full mb-2" />
                <SkeletonText className="w-3/4" tone="subtle" />
              </div>
            </div>
          )}
          <div ref={endRef} />
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void ask(draft);
        }}
        className="flex items-center gap-2"
      >
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          maxLength={500}
          placeholder="Ask about your money..."
          className="flex-1 rounded-xl border border-stone-200/70 dark:border-white/8 bg-white dark:bg-ink-700 px-3.5 py-2.5 text-sm text-brand-black dark:text-ink-50 placeholder:text-gray-400 dark:placeholder:text-ink-50/40 focus:outline-none focus:ring-2 focus:ring-brand-green dark:focus:ring-mint"
        />
        <button
          type="submit"
          disabled={!draft.trim() || pending}
          className="rounded-xl bg-brand-green dark:bg-pine-deep px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50 hover:opacity-90 transition-opacity"
        >
          {pending ? "Asking…" : "Ask"}
        </button>
      </form>

      <p className="text-xs text-gray-400 dark:text-ink-50/40">
        Compound observes your data — not financial advice.
      </p>
    </div>
  );
}
