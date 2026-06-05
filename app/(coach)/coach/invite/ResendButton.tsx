"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { resendCoachInvite } from "./actions";

export default function ResendButton({ invitationId }: { invitationId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  function onClick() {
    setFeedback(null);
    startTransition(async () => {
      try {
        const fd = new FormData();
        fd.append("invitationId", invitationId);
        const res = await resendCoachInvite(fd);
        if (res.ok) {
          setFeedback({ kind: "ok", text: "Resent" });
          setTimeout(() => setFeedback(null), 4000);
          router.refresh();
        } else {
          setFeedback({ kind: "error", text: res.error });
        }
      } catch {
        setFeedback({ kind: "error", text: "Couldn't reach the server. Please try again." });
      }
    });
  }

  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        onClick={onClick}
        disabled={pending}
        className="text-xs font-semibold text-brand-green hover:underline disabled:opacity-50"
      >
        {pending ? "Sending…" : "Resend"}
      </button>
      {feedback && (
        <span
          role={feedback.kind === "error" ? "alert" : "status"}
          className={
            feedback.kind === "error"
              ? "text-xs text-rose-600 max-w-xs truncate"
              : "text-xs text-emerald-700"
          }
          title={feedback.kind === "error" ? feedback.text : undefined}
        >
          {feedback.text}
        </span>
      )}
    </span>
  );
}
