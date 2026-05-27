"use server";

/**
 * Server actions for transfer pairing. Wired from:
 *   - SuggestedTransfersCard on /app/transactions (confirm / reject)
 *   - TransactionRow context menu (mark as transfer / unlink)
 */

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/auth/server";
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

async function getUser() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/auth/sign-in");
  return user;
}

export async function confirmTransferPair(pairId: string) {
  if (typeof pairId !== "string" || !/^[0-9a-f-]{36}$/i.test(pairId)) {
    return { error: "Invalid pair id" };
  }
  const user = await getUser();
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
  if (typeof pairId !== "string" || !/^[0-9a-f-]{36}$/i.test(pairId)) {
    return { error: "Invalid pair id" };
  }
  const user = await getUser();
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
  if (typeof pairId !== "string" || !/^[0-9a-f-]{36}$/i.test(pairId)) {
    return { error: "Invalid pair id" };
  }
  const user = await getUser();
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
  return {};
}

export async function markTransactionAsTransfer(txnId: string) {
  if (typeof txnId !== "string" || !/^[0-9a-f-]{36}$/i.test(txnId)) {
    return { error: "Invalid transaction id" };
  }
  const user = await getUser();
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
  return {};
}
