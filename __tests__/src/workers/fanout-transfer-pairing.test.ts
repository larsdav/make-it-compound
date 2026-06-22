/**
 * Regression test for the transfer_pairing orphan-race fix.
 *
 * The producer enqueues from the LEDGER (no profiles join), so a deleted user
 * whose ledger rows linger gets fanned out. The handler's profiles pre-check
 * reads DB_CORE, which can serve a STALE replica still showing the profile —
 * the check passes, then `ensureSystemCategories` INSERTs a category whose
 * user_id FKs profiles(id) on the PRIMARY and fails. Before the fix that threw,
 * the message retried forever into the DLQ. A FK failure for this user is the
 * same orphan case and must be acked; any other error must still retry.
 */

const runPairingForUser = jest.fn();

jest.mock("@/lib/plaid/sync", () => ({
  runPairingForUser: (...args: unknown[]) => runPairingForUser(...args),
}));

import { handleFanoutBatch } from "@/src/workers/fanout";

/** Minimal env: profiles pre-check returns a (possibly stale) row. */
function envWithProfile() {
  return {
    DB_CORE: {
      prepare: () => ({
        bind: () => ({ first: async () => ({ "1": 1 }) }),
      }),
    },
  } as never;
}

function batchWith(msgBody: unknown) {
  const ack = jest.fn();
  const retry = jest.fn();
  return {
    ack,
    retry,
    batch: {
      messages: [{ body: msgBody, ack, retry }],
    } as never,
  };
}

const PAIRING_MSG = { kind: "transfer_pairing", userId: "u1", runDate: "2026-06-19T02:00:00.000Z" };

beforeEach(() => runPairingForUser.mockReset());

describe("transfer_pairing dispatch", () => {
  it("acks (does not retry) when pairing hits a FOREIGN KEY failure — orphan race", async () => {
    runPairingForUser.mockRejectedValue(
      new Error("D1_ERROR: FOREIGN KEY constraint failed: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_FOREIGNKEY)"),
    );
    const { ack, retry, batch } = batchWith(PAIRING_MSG);
    await handleFanoutBatch(batch, envWithProfile());

    expect(ack).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
  });

  it("still retries on a non-FK error (transient failure)", async () => {
    runPairingForUser.mockRejectedValue(new Error("D1_ERROR: network blip"));
    const { ack, retry, batch } = batchWith(PAIRING_MSG);
    await handleFanoutBatch(batch, envWithProfile());

    expect(retry).toHaveBeenCalledTimes(1);
    expect(ack).not.toHaveBeenCalled();
  });

  it("acks on success", async () => {
    runPairingForUser.mockResolvedValue(undefined);
    const { ack, retry, batch } = batchWith(PAIRING_MSG);
    await handleFanoutBatch(batch, envWithProfile());

    expect(ack).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
  });
});
