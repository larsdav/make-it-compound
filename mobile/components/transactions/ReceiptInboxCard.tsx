/**
 * Receipt Inbox (migration 0139) — capture-first receipts uploaded without a
 * chosen transaction, awaiting a user-confirmed match. Mounted at the top of
 * the transactions screen (mobile/app/(app)/transactions/index.tsx).
 *
 * Mirrors the per-transaction receipts UI on the detail screen
 * (mobile/app/(app)/transactions/[id].tsx) — same camera version-gate,
 * upload flow (5 MB guard, RN FormData), pending-extraction poll schedule,
 * and ApiError-message-first error handling. See app/api/receipts/inbox/
 * route.ts + [inboxId]/route.ts + [inboxId]/match/route.ts for the contract.
 *
 * Always renders the compact "Add receipt" row (44pt) at the top, even while
 * the inbox is loading/empty — the "Receipt inbox (N)" card only appears
 * once there's at least one unmatched receipt.
 */
import { useEffect, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { Image } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import * as Application from "expo-application";
import * as Haptics from "expo-haptics";
import { useMutation, useQuery } from "@tanstack/react-query";
import { formatCurrency, formatDate } from "@compound/shared";
import { api, ApiError } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { messageForError } from "@/lib/errors/messages";
import { ActionSheet, Card, useToast } from "@/components/ui";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

/**
 * Camera capture is gated on the RUNNING native binary carrying the
 * expo-image-picker permission strings — mirrors CAMERA_MIN_NATIVE_BUILD /
 * cameraCaptureAvailable in app/(app)/transactions/[id].tsx exactly (that
 * helper isn't exported; copied here rather than adding a shared module for
 * two call sites). Keep in sync if the gate build number ever changes.
 */
const CAMERA_MIN_NATIVE_BUILD = Platform.select<string | number>({ ios: "64", android: 64 });

function cameraCaptureAvailable(): boolean {
  if (CAMERA_MIN_NATIVE_BUILD === undefined) return false;
  const running = Number(Application.nativeBuildVersion); // Number(null) = 0 → gated off
  const min = Number(CAMERA_MIN_NATIVE_BUILD);
  return Number.isFinite(running) && Number.isFinite(min) && running >= min;
}

/** Same ApiError-message-first pattern as the detail screen's
 *  attachmentErrorMessage — the inbox routes return user-ready `error`
 *  strings (409 inbox_full / 409 attachment_limit / 413 too large / 400
 *  unsupported type), so show them verbatim instead of routing through
 *  messageForError's generic HTTP-class fallbacks. */
function receiptErrorMessage(err: unknown): string {
  return err instanceof ApiError ? err.message : messageForError(err);
}

/** One receipt's summary line: merchant/total/date once extraction lands,
 *  "Reading receipt…" while pending, else the filename (pre-extraction PDF /
 *  failed image). */
function summaryLine(r: { filename: string; extraction?: { status: string; merchant?: string | null; date?: string | null; totalCents?: number | null } }): string {
  const ex = r.extraction;
  if (!ex || ex.status === "pending") return "Reading receipt…";
  if (ex.status !== "done") return r.filename;
  const parts = [
    ex.merchant ?? null,
    ex.totalCents != null ? formatCurrency(ex.totalCents) : null,
    ex.date ? formatDate(ex.date, "short") : null,
  ].filter((p): p is string => Boolean(p));
  return parts.length > 0 ? parts.join(" · ") : r.filename;
}

export function ReceiptInboxCard() {
  const toast = useToast();
  const [addSheetOpen, setAddSheetOpen] = useState(false);
  const [dismissId, setDismissId] = useState<string | null>(null);

  const inboxQuery = useQuery({
    queryKey: queryKeys.receiptInbox,
    queryFn: api.receiptInbox.list,
    staleTime: 60 * 1000,
  });
  const receipts = inboxQuery.data?.receipts ?? [];

  // Pending-extraction poll: the vision pass runs server-side after the
  // upload 201, so a fresh receipt arrives status "pending" — refetch the
  // inbox at ~6s and ~14s so "Reading receipt…" resolves without a manual
  // refresh. Keyed on the joined pending-id string (a new upload restarts
  // the schedule); timeouts cleared on cleanup. Mirrors the detail screen's
  // attachment poll exactly.
  const pendingIds = receipts
    .filter((r) => r.extraction?.status === "pending")
    .map((r) => r.id)
    .join(",");
  useEffect(() => {
    if (!pendingIds) return;
    const timeouts = [6_000, 14_000, 28_000, 50_000, 80_000, 115_000].map((ms) =>
      setTimeout(() => {
        void queryClient.invalidateQueries({ queryKey: queryKeys.receiptInbox });
      }, ms),
    );
    return () => timeouts.forEach((t) => clearTimeout(t));
  }, [pendingIds]);

  // Authed <Image> sources for non-PDF receipt thumbnails, resolved once per
  // id set (react-query caches/dedupes).
  const imageIds = receipts.filter((r) => r.contentType !== "application/pdf").map((r) => r.id);
  const sourcesQuery = useQuery({
    queryKey: ["receipt-inbox-sources", imageIds.join(",")],
    queryFn: async (): Promise<Record<string, { uri: string; headers: Record<string, string> }>> => {
      const entries = await Promise.all(
        imageIds.map(async (id) => [id, await api.receiptInbox.source(id)] as const),
      );
      return Object.fromEntries(entries);
    },
    enabled: imageIds.length > 0,
    staleTime: 5 * 60 * 1000,
  });

  const uploadMutation = useMutation({
    mutationFn: (input: { uri: string; mimeType: string; filename: string }) =>
      api.receiptInbox.upload(input.uri, input.mimeType, input.filename),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.receiptInbox });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      toast.show({ message: "Receipt added.", variant: "success" });
    },
    onError: (err) => toast.show({ message: receiptErrorMessage(err), variant: "error" }),
  });

  const matchMutation = useMutation({
    mutationFn: ({ id, transactionId }: { id: string; transactionId: string }) =>
      api.receiptInbox.match(id, transactionId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.receiptInbox });
      void queryClient.invalidateQueries({ queryKey: queryKeys.transactions.all });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      toast.show({ message: "Receipt attached.", variant: "success" });
    },
    onError: (err) => toast.show({ message: receiptErrorMessage(err), variant: "error" }),
  });

  const dismissMutation = useMutation({
    mutationFn: (id: string) => api.receiptInbox.dismiss(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.receiptInbox });
      toast.show({ message: "Receipt dismissed.", variant: "success" });
    },
    onError: (err) => toast.show({ message: receiptErrorMessage(err), variant: "error" }),
  });

  // Shared upload tail for both capture paths (library + camera) — mirrors
  // uploadReceiptAsset in the detail screen, including the client-side 5 MB
  // guard (best-effort; the server is the real enforcement point).
  const uploadReceiptAsset = (asset: ImagePicker.ImagePickerAsset) => {
    if (asset.fileSize && asset.fileSize > 5 * 1024 * 1024) {
      toast.show({ message: "That photo is over 5 MB — try a smaller one.", variant: "error" });
      return;
    }
    uploadMutation.mutate({
      uri: asset.uri,
      mimeType: asset.mimeType ?? "image/jpeg",
      filename: asset.fileName ?? "receipt.jpg",
    });
  };

  const pickReceipt = async () => {
    if (uploadMutation.isPending) return;
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      quality: 0.8,
    });
    const asset = result.assets?.[0];
    if (result.canceled || !asset) return;
    uploadReceiptAsset(asset);
  };

  // Camera capture — only reachable on native builds ≥ CAMERA_MIN_NATIVE_BUILD
  // (the Add row hides the option otherwise). The OS permission prompt uses
  // the app.json expo-image-picker strings.
  const takeReceiptPhoto = async () => {
    if (uploadMutation.isPending) return;
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      toast.show({ message: "Camera permission needed — enable it in Settings.", variant: "error" });
      return;
    }
    const result = await ImagePicker.launchCameraAsync({ quality: 0.8 });
    const asset = result.assets?.[0];
    if (result.canceled || !asset) return;
    uploadReceiptAsset(asset);
  };

  const openAddReceipt = () => {
    if (uploadMutation.isPending) return;
    if (cameraCaptureAvailable()) setAddSheetOpen(true);
    else void pickReceipt();
  };

  const dismissTarget = receipts.find((r) => r.id === dismissId) ?? null;

  return (
    <>
      {/* Always-visible compact add row — never hidden by loading/empty
          inbox state. */}
      <View className="flex-row justify-end px-4 pt-2">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Add receipt"
          disabled={uploadMutation.isPending}
          onPress={openAddReceipt}
          className="flex-row items-center gap-1.5 active:opacity-70"
          style={{ minHeight: MIN_TOUCH_TARGET }}
        >
          <Text style={{ fontSize: 16 }}>📷</Text>
          <Text className="font-sans text-sm font-semibold text-primary">
            {uploadMutation.isPending ? "Adding…" : "Add receipt"}
          </Text>
        </Pressable>
      </View>

      {!inboxQuery.isLoading && receipts.length > 0 ? (
        <Card style={{ marginHorizontal: 16, marginTop: 4, marginBottom: 8 }}>
          <Text className="mb-3 font-sans text-sm font-semibold text-foreground">
            Receipt inbox ({receipts.length})
          </Text>
          <View className="gap-4">
            {receipts.map((r) => {
              const isPdf = r.contentType === "application/pdf";
              const source = sourcesQuery.data?.[r.id];
              const isDone = r.extraction?.status === "done";
              return (
                <View key={r.id} className="flex-row">
                  <View
                    className="items-center justify-center overflow-hidden"
                    style={{ width: 56, height: 56, borderRadius: 10, backgroundColor: colors.muted }}
                  >
                    {isPdf ? (
                      <Text style={{ fontSize: 22 }}>📄</Text>
                    ) : source ? (
                      <Image source={source} style={{ width: 56, height: 56 }} contentFit="cover" />
                    ) : null}
                  </View>
                  <View className="ml-3 flex-1">
                    <View className="flex-row items-start justify-between">
                      <Text
                        className="mr-2 flex-1 font-sans text-sm font-medium text-foreground"
                        numberOfLines={1}
                      >
                        {summaryLine(r)}
                      </Text>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Dismiss receipt ${r.filename}`}
                        disabled={dismissMutation.isPending}
                        onPress={() => setDismissId(r.id)}
                        hitSlop={12}
                        className="items-center justify-center active:opacity-70"
                        style={{ width: MIN_TOUCH_TARGET, height: MIN_TOUCH_TARGET, marginTop: -10, marginRight: -10 }}
                      >
                        <Text className="font-sans text-base text-muted-foreground">✕</Text>
                      </Pressable>
                    </View>

                    {/* Server-suggested matches — user-confirmed only, never
                        auto-applied (specs contract). */}
                    {isDone && r.candidates.length > 0 ? (
                      <View className="mt-2 gap-2">
                        {r.candidates.map((c) => {
                          const attaching =
                            matchMutation.isPending &&
                            matchMutation.variables?.id === r.id &&
                            matchMutation.variables?.transactionId === c.transactionId;
                          return (
                            <View
                              key={c.transactionId}
                              className="flex-row items-center justify-between"
                            >
                              <Text
                                className="mr-2 flex-1 font-sans text-xs text-muted-foreground"
                                numberOfLines={1}
                              >
                                {`${c.name} · ${formatCurrency(c.amountCents)} · ${formatDate(c.date, "short")}`}
                              </Text>
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={`Attach receipt to ${c.name}`}
                                disabled={matchMutation.isPending}
                                onPress={() =>
                                  matchMutation.mutate({ id: r.id, transactionId: c.transactionId })
                                }
                                className="items-center justify-center rounded-full px-3 active:opacity-70"
                                style={{
                                  minHeight: MIN_TOUCH_TARGET - 12,
                                  backgroundColor: colors.primary,
                                  opacity: matchMutation.isPending && !attaching ? 0.5 : 1,
                                }}
                              >
                                <Text
                                  className="font-sans text-xs font-semibold"
                                  style={{ color: colors.onPrimary }}
                                >
                                  {attaching ? "Attaching…" : "Attach"}
                                </Text>
                              </Pressable>
                            </View>
                          );
                        })}
                      </View>
                    ) : isDone ? (
                      <Text className="mt-1 font-sans text-xs text-muted-foreground">
                        No matching transaction found — attach it from a transaction's detail page.
                      </Text>
                    ) : null}
                  </View>
                </View>
              );
            })}
          </View>
        </Card>
      ) : null}

      <ActionSheet
        isOpen={addSheetOpen}
        onClose={() => setAddSheetOpen(false)}
        title="Add a receipt"
        actions={[
          { label: "Take photo", onPress: () => void takeReceiptPhoto() },
          { label: "Choose from library", onPress: () => void pickReceipt() },
        ]}
      />

      <ActionSheet
        isOpen={dismissId !== null}
        onClose={() => setDismissId(null)}
        title={
          dismissTarget
            ? `Dismiss this receipt? "${dismissTarget.filename}" will be removed from your inbox.`
            : "Dismiss this receipt?"
        }
        actions={[
          {
            label: "Dismiss Receipt",
            variant: "danger",
            onPress: () => {
              if (dismissId) dismissMutation.mutate(dismissId);
              setDismissId(null);
            },
          },
        ]}
      />
    </>
  );
}
