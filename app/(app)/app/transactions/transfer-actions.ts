"use server";

/**
 * Server actions for transfer pairing. Wired from:
 *   - SuggestedTransfersCard on /app/transactions (confirm / reject)
 *   - TransactionRow context menu (mark as transfer / unlink)
 *
 * Cache invalidation: the mutating pairing helpers (confirmPair /
 * unlinkPair / markAsTransferManual in lib/transfers/pairing.ts) bust the
 * transaction-derived KV caches (dashboard aggregates, recurring, wealth-
 * building) THEMSELVES — these actions only handle Next route revalidation.
 * rejectPair touches only transfer_pairs, so no bust is needed there.
 */

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getEnvAsync } from "@/lib/cf-context";
import { auditAction } from "@/lib/audit";
import { ensureSystemCategories } from "@/lib/categories/system";
import {
  confirmPair,
  rejectPair,
  unlinkPair,
  markAsTransferManual,
} from "@/lib/transfers/pairing";
import { toUserMessage } from "@/lib/errors";
import { requireRequestUser } from "@/lib/auth/request-user";

const uuidSchema = z.string().uuid();

export async function confirmTransferPair(pairId: string) {
  if (!uuidSchema.safeParse(pairId).success) {
    return { error: "Invalid pair id" };
  }
  const user = await requireRequestUser();
  const env = await getEnvAsync();
  let pair: { outflow_txn_id: string | null; inflow_txn_id: string | null } | null = null;
  try {
    const { accountTransferId } = await ensureSystemCategories(user.id, env);
    pair = await confirmPair(pairId, user.id, accountTransferId, env);
    if (!pair) return { error: "Pair not found or already handled" };
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "transfer.pair_confirmed",
    resourceType: "transfer_pair",
    resourceId:   pairId,
    metadata:     { outflow_txn_id: pair.outflow_txn_id, inflow_txn_id: pair.inflow_txn_id },
    success:      true,
  });
  revalidatePath("/app/transactions");
  revalidatePath("/app/budget");
  revalidatePath("/app");
  return {};
}

export async function rejectTransferPair(pairId: string) {
  if (!uuidSchema.safeParse(pairId).success) {
    return { error: "Invalid pair id" };
  }
  const user = await requireRequestUser();
  const env = await getEnvAsync();
  let pair: { outflow_txn_id: string | null; inflow_txn_id: string | null } | null = null;
  try {
    pair = await rejectPair(pairId, user.id, env);
    if (!pair) return { error: "Pair not found or already handled" };
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "transfer.pair_rejected",
    resourceType: "transfer_pair",
    resourceId:   pairId,
    metadata:     { outflow_txn_id: pair.outflow_txn_id, inflow_txn_id: pair.inflow_txn_id },
    success:      true,
  });
  revalidatePath("/app/transactions");
  return {};
}

export async function unlinkTransferPair(pairId: string) {
  if (!uuidSchema.safeParse(pairId).success) {
    return { error: "Invalid pair id" };
  }
  const user = await requireRequestUser();
  const env = await getEnvAsync();
  let pair: { outflow_txn_id: string | null; inflow_txn_id: string | null } | null = null;
  try {
    pair = await unlinkPair(pairId, user.id, env);
    if (!pair) return { error: "Pair not found" };
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  void auditAction({
    userId:       user.id,
    action:       "transfer.pair_unlinked",
    resourceType: "transfer_pair",
    resourceId:   pairId,
    metadata:     { outflow_txn_id: pair.outflow_txn_id, inflow_txn_id: pair.inflow_txn_id },
    success:      true,
  });
  revalidatePath("/app/transactions");
  revalidatePath("/app/budget");
  revalidatePath("/app");
  return {};
}

export async function markTransactionAsTransfer(txnId: string) {
  if (!uuidSchema.safeParse(txnId).success) {
    return { error: "Invalid transaction id" };
  }
  const user = await requireRequestUser();
  const env = await getEnvAsync();
  try {
    const { accountTransferId } = await ensureSystemCategories(user.id, env);
    const pairId = await markAsTransferManual(txnId, user.id, accountTransferId, env);
    if (!pairId) return { error: "Transaction not found" };
    void auditAction({
      userId:       user.id,
      action:       "transfer.marked_manual",
      resourceType: "transfer_pair",
      resourceId:   pairId,
      metadata:     { txn_id: txnId },
      success:      true,
    });
  } catch (err) {
    return { error: toUserMessage(err) };
  }
  revalidatePath("/app/transactions");
  revalidatePath("/app/budget");
  revalidatePath("/app");
  return {};
}
