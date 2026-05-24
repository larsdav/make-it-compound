/**
 * Wraps react-native-plaid-link-sdk in a "Connect" button. Lifecycle:
 *
 *   1. Tap → POST /api/plaid/link-token/create
 *   2. Open Plaid Link with the returned token
 *   3. On success → POST /api/plaid/exchange with publicToken
 *   4. Invalidate accounts cache so the next render shows new rows
 *
 * Failure modes are surfaced via toast. The SDK lives in dev-client
 * only (Plaid's native modules can't run in Expo Go); the screen that
 * mounts this should explain that to the user when running in Go.
 *
 * Import note: we resolve `react-native-plaid-link-sdk` lazily via
 * `require` so test runs that don't have the native module don't blow
 * up at module-load time.
 */

import { useState } from "react";
import { Button } from "@/components/Button";
import { toast } from "@/components/Toast";
import { useQueryClient } from "@tanstack/react-query";
import { createPlaidLinkToken, exchangePlaidPublicToken } from "@/api/endpoints";
import { qk } from "@/api/queryClient";
import { successHaptic, errorHaptic } from "@/util/haptics";

interface Props {
  label?: string;
  testID?: string;
  /** Optional callback fired after a successful exchange (so the screen can navigate). */
  onConnected?: () => void;
}

export function PlaidLinkLauncher({ label = "Connect a bank", testID, onConnected }: Props) {
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();

  async function start() {
    setBusy(true);
    try {
      // Lazy-load the SDK. If the native module isn't installed (Expo Go),
      // throw a friendly error.
      let Plaid: typeof import("react-native-plaid-link-sdk");
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        Plaid = require("react-native-plaid-link-sdk") as typeof import("react-native-plaid-link-sdk");
      } catch {
        toast.error("Plaid is only available in a development build, not Expo Go.");
        return;
      }

      const { linkToken } = await createPlaidLinkToken();

      const openProps = {
        token: linkToken,
        onSuccess: async (success: { publicToken: string; metadata: unknown }) => {
          try {
            await exchangePlaidPublicToken(success.publicToken, success.metadata);
            successHaptic();
            toast.success("Bank connected");
            qc.invalidateQueries({ queryKey: qk.accounts.all });
            onConnected?.();
          } catch (e) {
            errorHaptic();
            toast.error(e instanceof Error ? e.message : "Couldn't finish connecting.");
          }
        },
        onExit: (exit: { error?: { errorCode?: string; displayMessage?: string } }) => {
          if (exit.error) {
            toast.error(exit.error.displayMessage ?? "Bank connection cancelled");
          }
        },
      } as unknown as Parameters<typeof Plaid.open>[0];

      Plaid.open(openProps);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't start Plaid Link");
    } finally {
      setBusy(false);
    }
  }

  return <Button label={label} loading={busy} onPress={start} testID={testID} />;
}
