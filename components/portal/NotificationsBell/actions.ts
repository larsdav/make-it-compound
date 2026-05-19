"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/auth/server";
import { markRead as markReadLib, dismiss as dismissLib, dismissAll as dismissAllLib } from "@/lib/notifications";

/**
 * Server actions for the NotificationsBell.
 *
 * Both go through @/lib/notifications which uses the service-role admin
 * client. We still resolve the user from the session here so we can scope
 * every write to `auth.uid()` — a future bug elsewhere can't widen access
 * via these actions.
 */

async function requireUserId(): Promise<string> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Unauthorized");
  return user.id;
}

export async function markNotificationRead(formData: FormData): Promise<void> {
  const userId = await requireUserId();
  const id = formData.get("id");
  await markReadLib(userId, typeof id === "string" ? id : undefined);
  revalidatePath("/app");
  revalidatePath("/coach");
}

/** Mark every unread notification for the current user as read. */
export async function markAllNotificationsRead(): Promise<void> {
  const userId = await requireUserId();
  await markReadLib(userId);
  revalidatePath("/app");
  revalidatePath("/coach");
}

export async function dismissNotification(formData: FormData): Promise<void> {
  const userId = await requireUserId();
  const id = formData.get("id");
  if (typeof id !== "string") return;
  await dismissLib(userId, id);
  revalidatePath("/app");
  revalidatePath("/coach");
}

/** Dismiss every notification for the user — clears the dropdown. */
export async function dismissAllNotifications(): Promise<void> {
  const userId = await requireUserId();
  await dismissAllLib(userId);
  revalidatePath("/app");
  revalidatePath("/coach");
}
