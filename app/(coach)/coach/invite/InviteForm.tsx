"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { sendCoachInvite } from "./actions";
import { logClientError } from "@/lib/log-client";
import Input from "@/components/ui/Input";
import Textarea from "@/components/ui/Textarea";
import Button from "@/components/ui/Button";
import Alert from "@/components/ui/Alert";

export default function InviteForm() {
  const [status, setStatus] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [error, setError]   = useState("");
  const router = useRouter();

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setStatus("sending");
    setError("");
    const form = e.currentTarget;
    try {
      const result = await sendCoachInvite(new FormData(form));
      if (result.ok) {
        setStatus("sent");
        form.reset();
        // revalidatePath inside the action only invalidates the cache; the
        // current route doesn't re-fetch until we tell it to. Without this
        // the pending-invitations list above the form stays stale until the
        // coach navigates away and back.
        router.refresh();
      } else {
        setError(result.error);
        setStatus("error");
      }
    } catch (e) {
      // Server action threw (dropped connection / aborted RPC) — reset out of
      // the sending state so the button isn't stuck on a disabled spinner.
      logClientError("coach.invite_send_failed", e, { module: "coach.invite" });
      setError("Couldn't reach the server. Check your connection and try again.");
      setStatus("error");
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4 max-w-lg">
      <Input
        label="Client Email"
        name="email"
        type="email"
        required
        maxLength={254}
        autoComplete="email"
        inputMode="email"
        placeholder="them@example.com"
      />
      <Textarea
        label="Personal message (optional)"
        name="personalMessage"
        rows={4}
        maxLength={2000}
        placeholder="Quick note to your client — included in the invitation email."
      />

      {error && <Alert variant="danger">{error}</Alert>}
      {status === "sent" && (
        <Alert variant="success">Invitation sent. It expires in 7 days.</Alert>
      )}

      <Button type="submit" variant="primary" loading={status === "sending"}>
        {status === "sending" ? "Sending…" : "Send invitation"}
      </Button>
    </form>
  );
}
