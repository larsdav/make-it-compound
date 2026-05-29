"use client";

/**
 * "Ask Compound" — natural-language Q&A over the user's own financial data.
 *
 * Hits POST /api/chat/financial. Conversation history lives in component
 * state only (no persistence) — capped at 10 messages so the card never
 * grows unbounded. Cache is server-side (KV), so stable questions resolve
 * instantly without an AI call.
 */

import { useEffect, useRef, useState } from "react";

interface Message {
  role:    "user" | "assistant";
  content: string;
}

const SUGGESTIONS = [
  "What are my top expenses this month?",
  "How much did I spend on dining last month?",
  "Am I spending more than I earn?",
];

export function FinancialChatCard() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input,    setInput]    = useState("");
  const [loading,  setLoading]  = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef  = useRef<HTMLInputElement>(null);

  // Keep the latest message in view by scrolling the conversation container
  // itself — NOT scrollIntoView, which scrolls the nearest scrollable
  // ancestor (the page) and yanks the whole dashboard down on every message
  // and on mount. Skip while empty so first render doesn't jump the page.
  useEffect(() => {
    if (messages.length === 0) return;
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, loading]);

  async function ask(question: string) {
    const q = question.trim();
    if (!q || loading) return;

    setInput("");
    // Keep the last 9 messages so appending user + assistant never exceeds 10.
    setMessages((prev) => [...prev.slice(-9), { role: "user", content: q }]);
    setLoading(true);

    try {
      const res  = await fetch("/api/chat/financial", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ question: q }),
      });
      const json = (await res.json()) as { answer?: string };
      setMessages((prev) => [
        ...prev,
        {
          role:    "assistant",
          content: json.answer ?? "I couldn't answer that. Try asking differently.",
        },
      ]);
    } catch {
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: "Something went wrong. Please try again." },
      ]);
    } finally {
      setLoading(false);
      // Return focus to the input after the response lands.
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    ask(input);
  }

  return (
    <div className="rounded-2xl border border-stone-200 dark:border-gray-700 bg-white dark:bg-gray-900 flex flex-col overflow-hidden" style={{ minHeight: "280px", maxHeight: "420px" }}>

      {/* Header */}
      <div className="px-5 py-4 border-b border-stone-100 dark:border-gray-800 flex items-center gap-2.5 shrink-0">
        <span className="text-xl leading-none" aria-hidden="true">✨</span>
        <div className="flex-1 min-w-0">
          <p className="text-xs font-bold uppercase tracking-widest text-slate-500 dark:text-slate-400 leading-none mb-0.5">
            Ask Compound
          </p>
          <p className="text-[11px] text-slate-400 dark:text-slate-500 truncate">
            Questions about your finances, answered instantly
          </p>
        </div>
        <span
          className="inline-flex items-center gap-1 text-[9px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded-full bg-stone-100 dark:bg-gray-800 text-slate-400 dark:text-slate-500"
          title="Powered by Cloudflare Workers AI"
        >
          <svg className="w-2.5 h-2.5" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <path d="M8 1a.5.5 0 0 1 .5.5v1a.5.5 0 0 1-1 0v-1A.5.5 0 0 1 8 1zm4.243 2.757a.5.5 0 0 1 0 .707l-.707.707a.5.5 0 1 1-.707-.707l.707-.707a.5.5 0 0 1 .707 0zM13.5 8a.5.5 0 0 1-.5.5h-1a.5.5 0 0 1 0-1h1a.5.5 0 0 1 .5.5zM11.536 11.536a.5.5 0 0 1-.707 0l-.707-.707a.5.5 0 0 1 .707-.707l.707.707a.5.5 0 0 1 0 .707zM8 12a.5.5 0 0 1 .5.5v1a.5.5 0 0 1-1 0v-1A.5.5 0 0 1 8 12zM4.464 11.536a.5.5 0 0 1 0-.707l.707-.707a.5.5 1 1 1 .707.707l-.707.707a.5.5 0 0 1-.707 0zM3 8a.5.5 0 0 1 .5-.5h1a.5.5 0 0 1 0 1h-1A.5.5 0 0 1 3 8zm1.464-3.536a.5.5 0 0 1 .707 0l.707.707A.5.5 1 1 1 6.17 5.88l-.707-.707a.5.5 0 0 1 0-.707zM8 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6z" />
          </svg>
          AI
        </span>
      </div>

      {/* Conversation */}
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto px-4 py-3 space-y-2.5 min-h-0"
        aria-live="polite"
        aria-label="Conversation"
      >
        {/* Suggestion chips — only shown when the conversation is empty */}
        {messages.length === 0 && !loading && (
          <div className="space-y-1.5">
            <p className="text-[11px] text-slate-400 dark:text-slate-500 mb-2">Try asking:</p>
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => ask(s)}
                className="block w-full text-left text-xs px-3 py-2 rounded-lg border border-stone-200 dark:border-gray-700 bg-stone-50 dark:bg-gray-800 text-slate-600 dark:text-slate-300 hover:bg-stone-100 dark:hover:bg-gray-700 hover:border-stone-300 dark:hover:border-gray-600 transition-colors focus:outline-none focus:ring-2 focus:ring-brand-green/40"
              >
                {s}
              </button>
            ))}
          </div>
        )}

        {messages.map((msg, i) => (
          <div key={i} className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}>
            <div
              className={`max-w-[85%] px-3 py-2 text-sm leading-relaxed rounded-2xl ${
                msg.role === "user"
                  ? "bg-brand-green text-white rounded-br-sm"
                  : "bg-stone-100 dark:bg-gray-800 text-slate-700 dark:text-slate-200 rounded-bl-sm"
              }`}
            >
              {msg.content}
            </div>
          </div>
        ))}

        {/* Typing indicator */}
        {loading && (
          <div className="flex justify-start" aria-label="Thinking…">
            <div className="bg-stone-100 dark:bg-gray-800 px-4 py-3 rounded-2xl rounded-bl-sm inline-flex items-center gap-1">
              <span className="w-1.5 h-1.5 bg-slate-400 rounded-full animate-bounce" style={{ animationDelay: "0ms" }} />
              <span className="w-1.5 h-1.5 bg-slate-400 rounded-full animate-bounce" style={{ animationDelay: "160ms" }} />
              <span className="w-1.5 h-1.5 bg-slate-400 rounded-full animate-bounce" style={{ animationDelay: "320ms" }} />
            </div>
          </div>
        )}
      </div>

      {/* Input */}
      <form
        onSubmit={handleSubmit}
        className="px-4 pb-4 pt-2.5 shrink-0 border-t border-stone-100 dark:border-gray-800"
      >
        <div className="flex gap-2">
          <label htmlFor="financial-chat-input" className="sr-only">Ask a question about your finances</label>
          <input
            id="financial-chat-input"
            ref={inputRef}
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask about your spending…"
            maxLength={200}
            disabled={loading}
            autoComplete="off"
            className="flex-1 text-sm px-3 py-2 rounded-lg border border-stone-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-slate-800 dark:text-slate-200 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-green/40 focus:border-brand-green/50 disabled:opacity-50 transition-colors"
          />
          <button
            type="submit"
            disabled={!input.trim() || loading}
            aria-label="Send"
            className="px-3 py-2 bg-brand-green text-white rounded-lg hover:bg-emerald-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors focus:outline-none focus:ring-2 focus:ring-brand-green shrink-0"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
            </svg>
          </button>
        </div>
      </form>
    </div>
  );
}
