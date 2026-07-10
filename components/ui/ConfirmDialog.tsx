"use client";

import { useId, useState } from "react";
import type { ReactNode } from "react";
import Dialog from "@/components/ui/Dialog";
import Button from "@/components/ui/Button";
import Input from "@/components/ui/Input";

interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  /** Title rendered in the dialog header + used as the accessible name. */
  title: ReactNode;
  /** Body copy explaining the consequence of confirming. */
  children?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Style of the confirm button — "destructive" (default) for irreversible actions. */
  confirmVariant?: "destructive" | "primary";
  /** External pending state — disables both buttons and spins the confirm button. */
  loading?: boolean;
  /**
   * Require the user to type this exact phrase before the confirm button
   * enables (e.g. account deletion). Omit for a plain confirm/cancel dialog.
   */
  confirmPhrase?: string;
}

/**
 * Standard destructive-action confirmation modal, built on `<Dialog>`.
 * Generalizes the confirm-dialog markup independently hand-rolled by
 * `MfaPanel` (regenerate/replace authenticator) and `SessionsPanel`
 * (sign out everywhere else) — title, body copy, Cancel + destructive
 * Confirm buttons — and adds an optional "type this phrase to confirm" gate
 * for the highest-stakes actions, matching `DeleteAccountPanel`'s inline
 * confirm-phrase pattern.
 *
 * `onConfirm` is fired directly (no internal pending state) — pass `loading`
 * from the caller's own `useTransition`/`useState`, same as the panels this
 * replaces.
 *
 * @category Overlays
 */
export default function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  children,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  confirmVariant = "destructive",
  loading = false,
  confirmPhrase,
}: ConfirmDialogProps) {
  const [typed, setTyped] = useState("");
  const inputId = useId();
  const phraseReady = !confirmPhrase || typed === confirmPhrase;

  function handleClose() {
    if (loading) return;
    setTyped("");
    onClose();
  }

  return (
    <Dialog open={open} onClose={handleClose} title={title} size="sm">
      {children && (
        <div className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed mb-5">{children}</div>
      )}

      {confirmPhrase && (
        <div className="mb-5">
          <label htmlFor={inputId} className="block text-xs font-semibold text-gray-600 dark:text-ink-50/65 mb-1.5">
            Type <span className="font-mono text-danger">{confirmPhrase}</span> to confirm
          </label>
          <Input
            id={inputId}
            type="text"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={confirmPhrase}
            autoComplete="off"
            disabled={loading}
          />
        </div>
      )}

      <div className="flex gap-3">
        <Button type="button" variant="neutral" size="sm" fullWidth onClick={handleClose} disabled={loading}>
          {cancelLabel}
        </Button>
        <Button
          type="button"
          variant={confirmVariant}
          size="sm"
          fullWidth
          onClick={onConfirm}
          loading={loading}
          disabled={loading || !phraseReady}
        >
          {confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}
