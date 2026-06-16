import { useCallback, useState } from "react";
import { create, open, type LinkExit, type LinkSuccess } from "react-native-plaid-link-sdk";
import * as Sentry from "@sentry/react-native";
import { api } from "../lib/api";

export interface PlaidLinkResult {
  publicToken: string;
  institutionId: string | null;
  institutionName: string | null;
}

export interface OpenPlaidLinkOptions {
  /** Update mode for an existing item that needs re-auth. */
  mode?: "create" | "reauth";
  itemId?: string;
  onSuccess: (result: PlaidLinkResult) => void;
  /** Clean exit (user closed Link) — NOT an error. */
  onExit?: () => void;
  onError?: (error: unknown) => void;
}

/**
 * Wraps the native Plaid Link SDK: fetch a link token from the API, preload
 * Link, present it, and surface success/exit/error. The exchange call
 * (api.plaid.exchange) is the CALLER's job inside onSuccess — screens differ
 * in what they invalidate afterwards.
 */
export function usePlaidLink() {
  const [isOpening, setIsOpening] = useState(false);

  const openPlaidLink = useCallback(
    async ({ mode = "create", itemId, onSuccess, onExit, onError }: OpenPlaidLinkOptions) => {
      if (isOpening) return;
      setIsOpening(true);
      try {
        const { link_token } = await api.plaid.createLinkToken(
          mode === "reauth" && itemId ? { mode: "reauth", itemId } : {},
        );
        // Guard: handing an undefined token to the native SDK crashes the app
        // (the cause of the onboarding-stuck bug when the wire field name drifts).
        if (!link_token) {
          throw new Error("missing_link_token");
        }
        create({ token: link_token });
        open({
          onSuccess: (success: LinkSuccess) => {
            setIsOpening(false);
            onSuccess({
              publicToken: success.publicToken,
              institutionId: success.metadata.institution?.id ?? null,
              institutionName: success.metadata.institution?.name ?? null,
            });
          },
          onExit: (exit: LinkExit) => {
            setIsOpening(false);
            if (exit.error?.errorCode) {
              Sentry.captureMessage("plaid_link_exit_error", {
                extra: { code: exit.error.errorCode },
              });
              onError?.(exit.error);
            } else {
              onExit?.();
            }
          },
        });
      } catch (err) {
        setIsOpening(false);
        Sentry.captureException(err);
        onError?.(err);
      }
    },
    [isOpening],
  );

  return { openPlaidLink, isOpening };
}
