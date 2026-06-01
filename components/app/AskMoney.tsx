"use client";

/**
 * Ask-your-money input. Posts a free-text question to /api/ask and renders the
 * templated answer. No streaming, no model on the client — the server resolves
 * it deterministically. Example chips seed the common questions.
 */

import { useState } from "react";

const EXAMPLES = [
  "How much did I spend on groceries this month?",
  "What did I make last month?",
  "What's my biggest expense this year?",
  "How much budget do I have left?",
];

export default function AskMoney() {
  const [q, setQ] = useState("");
  const [answer, setAnswer] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function ask(question: string) {
    const trimmed = question.trim();
    if (trimmed.length < 2) return;
    setLoading(true);
    setAnswer(null);
    try {
      const res = await fetch("/api/ask", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: trimmed }),
      });
      const data = (await res.json()) as { answer?: string };
      setAnswer(data.answer ?? "Something went wrong — try rephrasing.");
    } catch {
      setAnswer("Couldn't reach your data just now. Try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="bg-white dark:bg-gray-900 rounded-2xl border border-stone-200/70 dark:border-gray-800 shadow-sm dark:shadow-none p-5 sm:p-6">
      <p className="text-xs font-bold uppercase tracking-widest text-brand-gold mb-1">Ask your money</p>
      <form
        onSubmit={(e) => { e.preventDefault(); ask(q); }}
        className="flex gap-2"
      >
        <input
          type="text"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="How much did I spend on coffee this month?"
          aria-label="Ask a question about your money"
          maxLength={200}
          className="flex-1 min-w-0 px-4 py-2.5 rounded-xl border border-stone-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-sm text-brand-black dark:text-white focus:outline-none focus:ring-2 focus:ring-brand-green"
        />
        <button
          type="submit"
          disabled={loading || q.trim().length < 2}
          className="shrink-0 px-4 py-2.5 rounded-xl bg-brand-green text-white text-sm font-semibold hover:bg-emerald-800 transition-colors disabled:opacity-50"
        >
          {loading ? "…" : "Ask"}
        </button>
      </form>

      {answer && (
        <p className="mt-3 text-sm text-brand-black dark:text-white bg-brand-green/5 dark:bg-brand-green/10 border border-brand-green/20 rounded-xl px-4 py-3">
          {answer}
        </p>
      )}

      {!answer && !loading && (
        <div className="mt-3 flex flex-wrap gap-2">
          {EXAMPLES.map((ex) => (
            <button
              key={ex}
              type="button"
              onClick={() => { setQ(ex); ask(ex); }}
              className="text-xs text-slate-500 dark:text-slate-400 border border-stone-200 dark:border-gray-700 rounded-full px-3 py-1 hover:bg-stone-50 dark:hover:bg-gray-800 transition-colors"
            >
              {ex}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
