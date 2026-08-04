"use client";

/**
 * Shared coach<->client message thread.
 *
 *   • `viewer` flips the sender bubble + which action helpers fire.
 *   • Optimistic send with rollback on failure.
 *   • Auto-scrolls to bottom on mount + new message.
 *   • Marks the thread read when opened (server action — fire-and-forget).
 *   • Mobile-friendly: single-column, large tap targets, textarea grows.
 *   • Empty state explains the boundary ("anything you wouldn't put in
 *     a session note is fine here").
 */

import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import type { CoachMessage } from "@/lib/coach/messages";
import {
  sendCoachMessage,
  markCoachThreadRead,
} from "@/app/(coach)/coach/clients/[id]/messages.actions";
import {
  sendClientMessage,
  markClientThreadRead,
} from "@/app/(app)/app/coach-messages.actions";
import Button from "@/components/ui/Button";
import EmptyState from "@/components/ui/EmptyState";
import { toastActionError } from "@/lib/errors/stale-deployment";
import { logClientError } from "@/lib/log-client";

interface Props {
  viewer:           "coach" | "client";
  customerId:       string;       // The client's user id (always — even when viewer="client")
  counterpartyName: string | null;
  initialMessages:  CoachMessage[];
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}
function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

export default function MessageThread({ viewer, customerId, counterpartyName, initialMessages }: Props) {
  const router = useRouter();
  const [messages, setMessages] = useState<CoachMessage[]>(initialMessages);
  const [draft, setDraft] = useState("");
  const [pending, startTransition] = useTransition();
  const scrollRef = useRef<HTMLDivElement>(null);

  // Scroll the messages list to its bottom WITHOUT touching the page scroll.
  // `scrollIntoView` would scroll every scrollable ancestor (including the
  // window), jumping the whole page to the bottom on load — scroll the inner
  // container directly instead.
  function scrollToBottom() {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }

  // Mark thread read on mount + scroll to bottom.
  useEffect(() => {
    void (viewer === "coach" ? markCoachThreadRead(customerId) : markClientThreadRead()).catch(() => {});
    scrollToBottom();
  }, [viewer, customerId]);

  useEffect(() => {
    scrollToBottom();
  }, [messages.length]);

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const body = draft.trim();
    if (!body) return;
    const tmpId = `tmp-${crypto.randomUUID()}`;
    const optimistic: CoachMessage = {
      id:         tmpId,
      coachId:    "",
      clientId:   customerId,
      senderRole: viewer,
      body,
      readAt:     null,
      createdAt:  new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimistic]);
    setDraft("");

    startTransition(async () => {
      try {
        const action = viewer === "coach"
          ? sendCoachMessage({ customerId, body })
          : sendClientMessage({ body });
        const res = await action;
        if (!res.ok) {
          setMessages((prev) => prev.filter((m) => m.id !== tmpId));
          setDraft(body);                                                     // restore draft
          toast.error(res.error);
          return;
        }
        router.refresh();
      } catch (err) {
        // Same recovery as the !res.ok path — a thrown send must not leave the
        // optimistic bubble sitting there as if it had been delivered, and the
        // typed message goes back in the box rather than being lost.
        logClientError("coach.message_send_failed", err, { module: "coach.messages", viewer });
        setMessages((prev) => prev.filter((m) => m.id !== tmpId));
        setDraft(body);
        toastActionError(err, "Couldn't send the message. Check your connection and try again — your message is back in the box.");
      }
    });
  }

  let lastDateLabel = "";
  return (
    <section
      className="bg-white dark:bg-ink-800 rounded-2xl border border-stone-200/70 dark:border-white/8 shadow-sm flex flex-col h-[520px] max-h-[80vh]"
      aria-labelledby="message-thread-heading"
    >
      <header className="px-5 py-3 border-b border-stone-100 dark:border-white/8">
        <h2 id="message-thread-heading" className="text-sm font-bold text-brand-black dark:text-ink-50">
          Messages
          {counterpartyName && (
            <span className="ml-2 text-xs font-normal text-gray-500 dark:text-ink-50/65">with {counterpartyName}</span>
          )}
        </h2>
        <p className="text-[11px] text-gray-500 dark:text-ink-50/65 mt-0.5">
          Short check-ins. For private notes only you should see, use session notes instead.
        </p>
      </header>

      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto px-4 py-4 space-y-2"
        aria-live="polite"
        aria-relevant="additions"
      >
        {messages.length === 0 ? (
          <EmptyState
            title="No messages yet"
            description="Say hi 👋 — quick check-ins are welcome here; anything more private belongs in session notes."
          />
        ) : (
          messages.map((m) => {
            const dateLabel = formatDate(m.createdAt);
            const showDate = dateLabel !== lastDateLabel;
            lastDateLabel = dateLabel;
            const mine = m.senderRole === viewer;
            return (
              <div key={m.id}>
                {showDate && (
                  <p className="text-[10px] uppercase tracking-wider text-gray-500 dark:text-ink-50/65 text-center my-3">{dateLabel}</p>
                )}
                <div className={`flex ${mine ? "justify-end" : "justify-start"}`}>
                  <div
                    className={`max-w-[80%] px-3 py-2 rounded-2xl text-sm whitespace-pre-wrap break-words ${
                      mine
                        ? "bg-brand-green dark:bg-pine-deep text-white rounded-br-sm"
                        : "bg-stone-100 dark:bg-ink-750 text-brand-black dark:text-ink-50 rounded-bl-sm"
                    }`}
                  >
                    {m.body}
                    <span
                      className={`block text-[10px] mt-1 ${mine ? "text-white/70" : "text-gray-500 dark:text-ink-50/65"}`}
                      title={new Date(m.createdAt).toLocaleString()}
                    >
                      {formatTime(m.createdAt)}
                      {mine && m.readAt && <span className="ml-1.5" title={`Read ${new Date(m.readAt).toLocaleString()}`}>✓ read</span>}
                    </span>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      <form onSubmit={onSubmit} className="border-t border-stone-100 dark:border-white/8 p-3 flex items-end gap-2">
        <label htmlFor="message-input" className="sr-only">Message</label>
        <textarea
          id="message-input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              onSubmit(e as unknown as React.FormEvent);
            }
          }}
          placeholder="Type a message…"
          rows={1}
          maxLength={4000}
          className="flex-1 resize-y min-h-[44px] max-h-32 rounded-xl border border-stone-200 dark:border-white/5 px-3 py-2 text-sm bg-white dark:bg-ink-900 text-brand-black dark:text-ink-50 focus:outline-none focus:ring-2 focus:ring-brand-green"
        />
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={pending || !draft.trim()}
          title="Send (Enter)"
        >
          Send
        </Button>
      </form>
    </section>
  );
}
