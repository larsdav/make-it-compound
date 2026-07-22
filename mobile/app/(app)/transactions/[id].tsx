import { useEffect, useMemo, useState } from "react";
import { Linking, Modal, Platform, Pressable, ScrollView, Text, View } from "react-native";
import { Image } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import * as Application from "expo-application";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import {
  calcPercentUsed,
  currentMonthKey,
  formatCurrency,
  formatDate,
  monthLabel,
  parseApiDate,
  type Category,
  type Transaction,
  type TransactionDetail,
} from "@compound/shared";
import { api, ApiError } from "@/lib/api";
import { queryKeys } from "@/constants/queryKeys";
import { queryClient } from "@/lib/queryClient";
import { trackEvent } from "@/lib/analytics";
import { messageForError } from "@/lib/errors/messages";
import { sharePdf } from "@/lib/share-pdf";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { Screen } from "@/components/layout/Screen";
import { Header } from "@/components/layout/Header";
import { CategoryPickerSheet } from "@/components/CategoryPickerSheet";
import { MethodBucketCard } from "@/components/MethodBucketCard";
import {
  ActionSheet,
  Badge,
  BottomSheet,
  Button,
  Card,
  Chip,
  CurrencyDisplay,
  CurrencyInput,
  DateField,
  ErrorState,
  Input,
  MerchantAvatar,
  ToastOutlet,
  useToast,
} from "@/components/ui";
import { TransactionDetailSkeleton } from "@/components/skeletons";
import { colors } from "@/constants/colors";
import { MIN_TOUCH_TARGET } from "@/constants/spacing";

const NOTE_LIMIT = 500;

/** One receipt/photo attachment (migration 0137) — the array element of the
 *  detail payload's optional `attachments` field. */
type AttachmentRow = NonNullable<TransactionDetail["attachments"]>[number];
/** Server cap (`ATTACHMENT_MAX_PER_TXN`, lib/transactions/attachments.ts) —
 *  duplicated here as a display constant since mobile can't import a
 *  server-only module; the server is the actual enforcement point. */
const MAX_ATTACHMENTS = 3;

/**
 * Camera capture ships with the app.json expo-image-picker permission
 * strings, which only land in the NEXT NATIVE BUILD after they were added
 * (added at iOS buildNumber 63 / Android versionCode 63 → present from
 * build 64). An older binary has no NSCameraUsageDescription, so launching
 * the camera there hard-crashes on iOS — the option must be gated on the
 * RUNNING binary, not the JS bundle (EAS Update alone can never enable it).
 * `Application.nativeBuildVersion` (expo-application — the typed home of
 * this value; expo-constants' `nativeBuildVersion` no longer exists in
 * SDK 54) is the running binary's CFBundleVersion / versionCode as a
 * numeric string, null in Expo Go. Any parse failure hides the camera
 * option and the Add tile goes straight to the photo library, like before.
 */
const CAMERA_MIN_NATIVE_BUILD = Platform.select<string | number>({ ios: "64", android: 64 });

function cameraCaptureAvailable(): boolean {
  if (CAMERA_MIN_NATIVE_BUILD === undefined) return false;
  const running = Number(Application.nativeBuildVersion); // Number(null) = 0 → gated off
  const min = Number(CAMERA_MIN_NATIVE_BUILD);
  return Number.isFinite(running) && Number.isFinite(min) && running >= min;
}

/** "2026-07-15" (device-local, never UTC-shifted) — mirrors the manual-add
 *  sheet's `isoDate` in transactions/index.tsx. */
function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** One merchant-history mini-chart bar. */
interface MerchantMonthlyBar {
  /** "YYYY-MM" key. */
  key: string;
  spendCents: number;
}

/**
 * Trailing `windowMonths` YYYY-MM keys ending with the CURRENT month, each
 * paired with its spend (0 for a month absent from `monthly`). Pure
 * year/month integer arithmetic — never `new Date("YYYY-MM-DD")`
 * string-parsing, which reads as UTC midnight and shifts a day west of UTC.
 */
function buildMerchantMonthlyBars(
  monthly: { month: string; spendCents: number }[],
  windowMonths: number,
): MerchantMonthlyBar[] {
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth(); // 0-indexed
  const byMonth = new Map(monthly.map((m) => [m.month, m.spendCents]));
  const bars: MerchantMonthlyBar[] = [];
  for (let i = windowMonths - 1; i >= 0; i--) {
    let year = currentYear;
    let month = currentMonth - i;
    while (month < 0) {
      month += 12;
      year -= 1;
    }
    const key = `${year}-${String(month + 1).padStart(2, "0")}`;
    bars.push({ key, spendCents: byMonth.get(key) ?? 0 });
  }
  return bars;
}

/** "2026-08" → "Aug". */
function monthAbbrev(key: string): string {
  const [yearStr, monthStr] = key.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  return new Intl.DateTimeFormat("en-US", { month: "short" }).format(new Date(year, month - 1, 1));
}

function formatFullDate(t: Transaction): string {
  const date = parseApiDate(t.date);
  const dateStr = new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(date);
  // Posting dates are timezone-less days; createdAt carries the sync time.
  const created = new Date(t.createdAt);
  const timeStr = Number.isNaN(created.getTime())
    ? null
    : new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(created);
  return timeStr ? `${dateStr} at ${timeStr}` : dateStr;
}

/** Source-aware caption for the category card (2026-07-15 detail widen).
 *  `source`/`confidence` are optional wire fields — undefined/null falls
 *  back to the original two-state copy so an older server payload renders
 *  identically to before. */
function categoryCaption(hasCategory: boolean, source?: string | null, confidence?: string | null): string {
  switch (source) {
    case "user":
      return "Set by you";
    case "rule":
      return "Applied automatically by your rule";
    case "ai":
      return `Categorized by AI${confidence ? ` (${confidence} confidence)` : ""}`;
    case "pfc":
      return "Suggested from your bank's data";
    case "system":
      return "Set automatically";
    default:
      return hasCategory ? "Manually categorized" : "Not categorized yet";
  }
}

/** Recurring-stream cadence → plain-English label (informational only, no
 *  advice/hype copy per the project-wide AI/notification rule). */
const FREQUENCY_LABELS: Record<string, string> = {
  WEEKLY: "weekly",
  BIWEEKLY: "every 2 weeks",
  SEMI_MONTHLY: "twice a month",
  MONTHLY: "monthly",
  ANNUALLY: "yearly",
};
function frequencyLabel(frequency: string): string {
  return FREQUENCY_LABELS[frequency] ?? "on a regular schedule";
}

/** Attachment-route errors carry a user-ready `error` string straight from
 *  the server (409 attachment_limit / 413 attachment_too_large / 400
 *  unsupported-type — see api.transactions.uploadAttachment's doc comment),
 *  so show ApiError's own message verbatim instead of routing it through
 *  messageForError's generic HTTP-class fallbacks (which would flatten
 *  "A transaction can hold up to 3 attachments" down to "Something went
 *  wrong"). Mirrors the existing has_splits override in this file's `update`
 *  mutation. Non-ApiError failures (network, PDF download/share) still fall
 *  back to messageForError. */
function attachmentErrorMessage(err: unknown): string {
  return err instanceof ApiError ? err.message : messageForError(err);
}

export default function TransactionDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();
  const { planTier } = useCurrentUser();
  const isPlus = planTier === "plus";
  const [pickerOpen, setPickerOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Manual core-field edit sheet (2026-07-15) — name/date/amount/isIncome,
  // owner-only + is_manual-only (mirrors the manual-add sheet's fields).
  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState("");
  const [editDate, setEditDate] = useState<Date>(new Date());
  const [editAmountCents, setEditAmountCents] = useState<number | null>(null);
  const [editIsIncome, setEditIsIncome] = useState(false);

  const detailKey = queryKeys.transactions.detail(id);
  const txnQuery = useQuery({
    queryKey: detailKey,
    queryFn: () => api.transactions.get(id),
    staleTime: 2 * 60 * 1000,
  });

  const categoriesQuery = useQuery({
    queryKey: queryKeys.categories,
    queryFn: api.categories.list,
    staleTime: 10 * 60 * 1000,
  });
  const catById = useMemo(
    () => new Map((categoriesQuery.data?.categories ?? []).map((c) => [c.id, c])),
    [categoriesQuery.data],
  );

  const accountsQuery = useQuery({
    queryKey: queryKeys.accounts,
    queryFn: api.accounts.list,
    staleTime: 15 * 60 * 1000,
  });

  const month = currentMonthKey();
  const isCurrentMonth = txnQuery.data?.date.slice(0, 7) === month;
  const budgetQuery = useQuery({
    queryKey: queryKeys.budget.month(month),
    queryFn: () => api.budget.get(`${month}-01`),
    staleTime: 10 * 60 * 1000,
    enabled: isCurrentMonth,
  });

  const update = useMutation({
    mutationFn: (patch: {
      categoryId?: string;
      notes?: string;
      excludedFromRate?: boolean;
      createRule?: boolean;
      // Manual core-field edits (2026-07-15) — see api.transactions.update's
      // TransactionUpdatePatch doc comment for the full contract.
      name?: string;
      date?: string;
      amount?: string;
      isIncome?: boolean;
    }) => api.transactions.update(id, patch),
    onMutate: async (patch) => {
      // Core-field edits (name/date/amount/isIncome) skip optimistic cache
      // patching — the amount/sign interplay and the downstream aggregates
      // (budget, dashboard) aren't safe to hand-patch here. onSuccess below
      // invalidates everything instead once the server confirms the write.
      const isCoreFieldEdit =
        patch.name !== undefined ||
        patch.date !== undefined ||
        patch.amount !== undefined ||
        patch.isIncome !== undefined;
      if (isCoreFieldEdit) return { previous: undefined };
      await queryClient.cancelQueries({ queryKey: detailKey });
      const previous = queryClient.getQueryData<TransactionDetail>(detailKey);
      queryClient.setQueryData<TransactionDetail>(detailKey, (old) =>
        old
          ? {
              ...old,
              categoryId: patch.categoryId ?? old.categoryId,
              notes: patch.notes ?? old.notes,
              excludedFromRate: patch.excludedFromRate ?? old.excludedFromRate,
            }
          : old,
      );
      return { previous };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(detailKey, ctx.previous);
      // messageForError has no mapping for the amount-edit-specific
      // `has_splits` code (only the shared budget/coach/plaid slugs are
      // registered there, and 409 isn't one of its HTTP-class fallbacks) —
      // for that one stable code, use the ApiError's own `message`, which
      // already carries the server's user-ready sentence ("This transaction
      // is split — remove the split before changing the amount.").
      const message =
        err instanceof ApiError && err.code === "has_splits" ? err.message : messageForError(err);
      toast.show({ message, variant: "error" });
    },
    onSuccess: (_data, vars) => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      if (vars.categoryId) {
        trackEvent("transaction_categorized");
        void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
        void queryClient.invalidateQueries({ queryKey: queryKeys.budget.all });
        // A category link (migration 0098) may have auto-assigned the method
        // bucket server-side — refresh the method summaries + this detail's
        // methodBucket fields.
        void queryClient.invalidateQueries({ queryKey: ["budget-method"] });
        void queryClient.invalidateQueries({ queryKey: detailKey });
      }
      if (vars.createRule) {
        // The rule back-applies across history server-side — refresh the
        // rules list and every transaction list so the change shows up.
        void queryClient.invalidateQueries({ queryKey: queryKeys.categoryRules });
        toast.show({
          message: "Rule saved — applied to matching transactions.",
          variant: "success",
        });
      }
      if (
        vars.name !== undefined ||
        vars.date !== undefined ||
        vars.amount !== undefined ||
        vars.isIncome !== undefined
      ) {
        void queryClient.invalidateQueries({ queryKey: detailKey });
        void queryClient.invalidateQueries({ queryKey: queryKeys.budget.all });
        void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
        toast.show({ message: "Transaction updated", variant: "success" });
      }
      void queryClient.invalidateQueries({ queryKey: queryKeys.transactions.all });
    },
  });

  const remove = useMutation({
    mutationFn: () => api.transactions.delete(id),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      // Deleting changes spend/income totals — refresh the lists, budget, and
      // dashboard (the server busts its caches too).
      void queryClient.invalidateQueries({ queryKey: queryKeys.transactions.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.budget.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      toast.show({ message: "Transaction deleted.", variant: "success" });
      router.back();
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  // ── Receipts (migration 0137) ───────────────────────────────────────────
  // Local list, seeded lazily from the fallback chain below rather than a
  // useState initializer — `txnQuery.data` isn't settled on first render, and
  // hooks can't live after the loading/error early-returns. `attachments`
  // stays null until the user actually adds/removes one; until then
  // `attachmentList` reads straight from the query, and every mutation's
  // onSuccess re-derives the next value from `attachmentList` itself (never
  // a stale `prev`), so it's always operating on the true current set.
  const [attachments, setAttachments] = useState<AttachmentRow[] | null>(null);
  const attachmentList: AttachmentRow[] = attachments ?? txnQuery.data?.attachments ?? [];
  const [deleteAttachmentId, setDeleteAttachmentId] = useState<string | null>(null);
  const [openingPdfId, setOpeningPdfId] = useState<string | null>(null);
  const [viewerAttachment, setViewerAttachment] = useState<AttachmentRow | null>(null);
  // Receipt intelligence (0138) — per-attachment "Show all N" items toggle,
  // and the add-receipt source sheet (camera vs library; camera is
  // native-build-gated, see cameraCaptureAvailable).
  const [showAllItemsFor, setShowAllItemsFor] = useState<Record<string, boolean>>({});
  const [addReceiptSheetOpen, setAddReceiptSheetOpen] = useState(false);
  // Receipt item-tag editor (2026-07-16): which line item's category chip is
  // being corrected — drives its own CategoryPickerSheet instance below.
  const [itemPickerTarget, setItemPickerTarget] = useState<{
    attachmentId: string;
    index: number;
    categoryId: string | null;
  } | null>(null);

  // Pending-extraction poll: the vision pass runs server-side AFTER the
  // upload 201 (waitUntil), so a fresh attachment arrives status "pending" —
  // refetch the detail at ~6s and ~14s so "Reading receipt…" resolves without
  // a manual refresh. Keyed on the joined pending-id string (a new upload
  // restarts the schedule); timeouts cleared on cleanup. After the refetch
  // lands, local `attachments` state resets to null so the fresh query data
  // (with the extraction) is what renders — the local list only bridges the
  // gap between a mutation and its refetch.
  const pendingExtractionIds = attachmentList
    .filter((a) => a.extraction?.status === "pending")
    .map((a) => a.id)
    .join(",");
  useEffect(() => {
    if (!pendingExtractionIds) return;
    const timeouts = [6_000, 14_000, 28_000, 50_000, 80_000, 115_000].map((ms) =>
      setTimeout(() => {
        void queryClient
          .invalidateQueries({ queryKey: queryKeys.transactions.detail(id) })
          .then(() => setAttachments(null));
      }, ms),
    );
    return () => timeouts.forEach((t) => clearTimeout(t));
  }, [pendingExtractionIds, id]);

  // Staged copy while pending (mirrors web AttachmentsCard): the extraction
  // is genuinely multi-step (text layer → page render → vision), so
  // advancing the label with elapsed time is honest AND reads as progress
  // instead of a stall. Client-side clock — the queue picks up in seconds.
  const [pendingElapsed, setPendingElapsed] = useState(0);
  useEffect(() => {
    if (!pendingExtractionIds) {
      setPendingElapsed(0);
      return;
    }
    const started = Date.now();
    const tick = setInterval(() => setPendingElapsed(Date.now() - started), 3_000);
    return () => clearInterval(tick);
  }, [pendingExtractionIds]);
  const pendingLabel =
    pendingElapsed < 10_000 ? "Reading receipt…"
    : pendingElapsed < 35_000 ? "Pulling out the merchant, total, and items…"
    : pendingElapsed < 65_000 ? "Taking a closer look at the numbers…"
    : "Almost done — double-checking the math…";

  // Manual re-scan for a pre-0138 attachment (no extraction field) or a
  // `failed` one. The route runs the vision pass INLINE, so the returned
  // attachment carries the final status — merge it into the local list for
  // an immediate render, then invalidate so the query cache catches up.
  const scanAttachmentMutation = useMutation({
    mutationFn: (attachmentId: string) => api.transactions.scanAttachment(attachmentId),
    onSuccess: (data) => {
      setAttachments(attachmentList.map((a) => (a.id === data.attachment.id ? data.attachment : a)));
      void queryClient.invalidateQueries({ queryKey: detailKey });
    },
    onError: (err) => toast.show({ message: attachmentErrorMessage(err), variant: "error" }),
  });

  // Correct one line item's category tag (2026-07-16) — receipt metadata
  // only, never the transaction. The response carries the refreshed
  // attachment (suggestions recomputed from the corrected tags); merge it
  // like the scan mutation does.
  const itemCategoryMutation = useMutation({
    mutationFn: (input: { attachmentId: string; index: number; categoryId: string | null }) =>
      api.transactions.setAttachmentItemCategory(input.attachmentId, input.index, input.categoryId),
    onSuccess: (data) => {
      setAttachments(attachmentList.map((a) => (a.id === data.attachment.id ? data.attachment : a)));
      void queryClient.invalidateQueries({ queryKey: detailKey });
    },
    onError: (err) => toast.show({ message: attachmentErrorMessage(err), variant: "error" }),
  });

  // Authed <Image> sources for the non-PDF attachments, resolved once per id
  // set (react-query caches/dedupes) rather than per render — every thumbnail
  // needs the same bearer header, just a different url.
  const imageAttachmentIds = useMemo(
    () => attachmentList.filter((a) => a.contentType !== "application/pdf").map((a) => a.id),
    [attachmentList],
  );
  const attachmentSourcesQuery = useQuery({
    queryKey: ["attachment-sources", imageAttachmentIds.join(",")],
    queryFn: async (): Promise<Record<string, { uri: string; headers: Record<string, string> }>> => {
      const entries = await Promise.all(
        imageAttachmentIds.map(
          async (attachmentId) => [attachmentId, await api.transactions.attachmentSource(attachmentId)] as const,
        ),
      );
      return Object.fromEntries(entries);
    },
    enabled: imageAttachmentIds.length > 0,
    staleTime: 5 * 60 * 1000,
  });

  const uploadAttachmentMutation = useMutation({
    mutationFn: (input: { uri: string; mimeType: string; filename: string }) =>
      api.transactions.uploadAttachment(id, input.uri, input.mimeType, input.filename),
    onSuccess: (data) => {
      setAttachments(data.attachments);
      void queryClient.invalidateQueries({ queryKey: detailKey });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      toast.show({ message: "Receipt added.", variant: "success" });
    },
    onError: (err) => toast.show({ message: attachmentErrorMessage(err), variant: "error" }),
  });

  const deleteAttachmentMutation = useMutation({
    mutationFn: (attachmentId: string) => api.transactions.deleteAttachment(attachmentId),
    onSuccess: (_data, attachmentId) => {
      setAttachments(attachmentList.filter((a) => a.id !== attachmentId));
      void queryClient.invalidateQueries({ queryKey: detailKey });
      toast.show({ message: "Receipt removed.", variant: "success" });
    },
    onError: (err) => toast.show({ message: attachmentErrorMessage(err), variant: "error" }),
  });

  // Shared upload tail for both capture paths (library + camera).
  const uploadReceiptAsset = (asset: ImagePicker.ImagePickerAsset) => {
    // Client-side guard mirrors the server's 5 MB cap (413
    // attachment_too_large) — catches the obvious case before spending an
    // upload round trip. fileSize is best-effort (absent on some platforms),
    // so the server stays the real enforcement point.
    if (asset.fileSize && asset.fileSize > 5 * 1024 * 1024) {
      toast.show({ message: "That photo is over 5 MB — try a smaller one.", variant: "error" });
      return;
    }
    uploadAttachmentMutation.mutate({
      uri: asset.uri,
      mimeType: asset.mimeType ?? "image/jpeg",
      filename: asset.fileName ?? "receipt.jpg",
    });
  };

  const pickReceipt = async () => {
    if (uploadAttachmentMutation.isPending || attachmentList.length >= MAX_ATTACHMENTS) return;
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      quality: 0.8,
    });
    const asset = result.assets?.[0];
    if (result.canceled || !asset) return;
    uploadReceiptAsset(asset);
  };

  // Camera capture — only reachable on native builds ≥ CAMERA_MIN_NATIVE_BUILD
  // (the Add tile hides the option otherwise; see the gate's doc comment).
  // The OS permission prompt uses the app.json expo-image-picker strings.
  const takeReceiptPhoto = async () => {
    if (uploadAttachmentMutation.isPending || attachmentList.length >= MAX_ATTACHMENTS) return;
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

  const openPdfAttachment = async (attachmentId: string, filename: string) => {
    if (openingPdfId) return;
    setOpeningPdfId(attachmentId);
    try {
      const { uri } = await api.transactions.attachmentSource(attachmentId);
      // fetch() can't hand expo-sharing a binary, and Linking.openURL doesn't
      // carry the Authorization header the private-bucket route requires —
      // sharePdf (already used for monthly-report PDFs, lib/share-pdf.ts)
      // downloads the bytes with the bearer header via expo-file-system, then
      // hands the local file to the native share sheet, which is how iOS/
      // Android "open" a file from this app.
      await sharePdf(uri, filename);
    } catch (err) {
      toast.show({ message: attachmentErrorMessage(err), variant: "error" });
    } finally {
      setOpeningPdfId(null);
    }
  };

  // ── HSA vault (migration 0144, Compound Plus) ───────────────────────────
  // Tag a settled expense as an HSA-reimbursable claim. Shares the
  // queryKeys.hsaVault cache with the dedicated vault screen so tagging/
  // removing here refreshes both. The query is enabled even before we know
  // whether this transaction qualifies (pending/isPlus gate the RENDER, not
  // the fetch) — one vault fetch per detail visit, same cost as the web
  // page's server read.
  const [hsaFormOpen, setHsaFormOpen] = useState(false);
  const [hsaAmountCents, setHsaAmountCents] = useState<number | null>(null);
  const [hsaNote, setHsaNote] = useState("");
  const [hsaRemoveConfirm, setHsaRemoveConfirm] = useState(false);

  const hsaVaultQuery = useQuery({
    queryKey: queryKeys.hsaVault,
    queryFn: api.hsa.vault,
    enabled: isPlus,
    staleTime: 60 * 1000,
  });

  const tagHsa = useMutation({
    mutationFn: () =>
      api.hsa.createReimbursable({
        transactionId: id,
        attachmentId: attachmentList[0]?.id,
        amountCents: hsaAmountCents ?? 0,
        notes: hsaNote.trim() || undefined,
      }),
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      toast.show({ message: "Added to your HSA vault", variant: "success" });
      setHsaFormOpen(false);
      setHsaNote("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.hsaVault });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  const removeHsaClaim = useMutation({
    mutationFn: (claimId: string) => api.hsa.deleteReimbursable(claimId),
    onSuccess: () => {
      toast.show({ message: "Removed from your HSA vault", variant: "success" });
      void queryClient.invalidateQueries({ queryKey: queryKeys.hsaVault });
    },
    onError: (err) => toast.show({ message: messageForError(err), variant: "error" }),
  });

  if (txnQuery.isLoading) {
    return (
      <Screen>
        <Header title="Transaction" />
        <TransactionDetailSkeleton />
      </Screen>
    );
  }
  if (txnQuery.isError || !txnQuery.data) {
    return (
      <Screen>
        <Header title="Transaction" />
        <ErrorState
          title="Couldn't load this transaction"
          body="It may have been removed, or the connection dropped."
          onRetry={() => void txnQuery.refetch()}
        />
      </Screen>
    );
  }

  const t = txnQuery.data;
  const category = t.categoryId ? catById.get(t.categoryId) : undefined;
  const account = (accountsQuery.data?.accounts ?? []).find((a) => a.id === t.accountId);
  const hasSplits = (t.splits?.length ?? 0) > 0;
  // HSA vault section gate — a settled expense only (never income, never a
  // still-pending charge you can't yet claim against). Mirrors web's
  // HsaClaimCard `isSettledExpense` check.
  const isSettledExpense = t.amountCents > 0 && !t.pending;
  const showHsaSection = isPlus && isSettledExpense;
  const hsaClaim = hsaVaultQuery.data?.reimbursables.find((r) => r.transactionId === t.id) ?? null;
  // Plaid Enrich's cleaned merchant name wins for display when present; the
  // raw bank descriptor (`t.name`) still shows below it when it differs.
  const displayName = t.merchantNameNormalized ?? t.merchantName ?? t.name;
  // Marketplace OR pass-through payment app (PayPal/Venmo/Cash App,
  // 2026-07-22) — the platform that processed the charge, when it differs
  // from the displayed merchant. Mirrors the web detail page.
  const marketplace = t.counterparties?.find(
    (c) => c.type === "marketplace" || c.type === "payment_app",
  );
  const marketplaceCaption =
    marketplace && marketplace.name.toLowerCase() !== displayName.toLowerCase()
      ? marketplace.name
      : null;
  // "Online purchase" / "In-store purchase" from Plaid's payment_channel
  // (2026-07-22) — per-transaction complement to the dashboard's aggregate
  // split. 'other'/null (manual + pre-0140 rows) render nothing.
  const channelCaption =
    t.paymentChannel === "online"
      ? "Online purchase"
      : t.paymentChannel === "in store"
        ? "In-store purchase"
        : null;
  // "13425 Community Rd #1700 · Poway, CA" — as much as Plaid gave us, most
  // specific first. Null for online purchases/transfers/manual rows/
  // pre-migration syncs, where Plaid returns no location at all.
  const locationCaption = (() => {
    const loc = t.location;
    if (!loc) return null;
    const parts: string[] = [];
    if (loc.address) parts.push(loc.storeNumber ? `${loc.address} #${loc.storeNumber}` : loc.address);
    else if (loc.storeNumber) parts.push(`#${loc.storeNumber}`);
    const cityRegion = [loc.city, loc.region].filter(Boolean).join(", ");
    if (cityRegion) parts.push(cityRegion);
    return parts.length > 0 ? parts.join(" · ") : null;
  })();
  // Plaid's `website` is a bare domain ("walmart.com") — add a scheme so
  // Linking.openURL gets a valid URL.
  const websiteHref = t.website
    ? (t.website.startsWith("http://") || t.website.startsWith("https://") ? t.website : `https://${t.website}`)
    : null;
  const budgetRow = (budgetQuery.data?.budgets ?? []).find((b) => b.categoryId === t.categoryId);
  const budgetPct =
    budgetRow && budgetRow.amountCents + budgetRow.rolloverCents > 0 && t.amountCents > 0
      ? Math.round(
          calcPercentUsed(t.amountCents, budgetRow.amountCents + budgetRow.rolloverCents),
        )
      : null;

  // Merchant spend mini-chart (2026-07-15) — only when there's enough signal
  // to bother charting; a single active month is just the total restated.
  const merchantActiveMonths = (t.merchantHistory?.monthly ?? []).filter((m) => m.spendCents > 0);
  const showMerchantChart = merchantActiveMonths.length >= 2;
  const merchantBars =
    showMerchantChart && t.merchantHistory?.monthly
      ? buildMerchantMonthlyBars(t.merchantHistory.monthly, t.merchantHistory.windowMonths)
      : [];
  const merchantMaxSpendCents = Math.max(1, ...merchantBars.map((b) => b.spendCents));
  const merchantAvgCents =
    showMerchantChart && t.merchantHistory
      ? Math.round(t.merchantHistory.spendCents / merchantActiveMonths.length)
      : null;

  // Precomputed (rather than re-deriving `attachmentSourcesQuery.data?.[id]`
  // inline in JSX) so the null-check narrows a plain local instead of relying
  // on TS to narrow a repeated optional-chain expression.
  const viewerSource = viewerAttachment ? attachmentSourcesQuery.data?.[viewerAttachment.id] : undefined;

  return (
    <Screen>
      <Header title={t.pending ? "Pending transaction" : "Transaction"} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 32 }}>
        <View className="items-center py-4">
          <View className="mb-3">
            <MerchantAvatar logoUrl={t.logoUrl} icon={category?.icon} color={category?.color} size={56} />
          </View>
          <CurrencyDisplay amountCents={-t.amountCents} size="display" colorCoded showSign={t.amountCents < 0} />
          <Text className="mt-2 text-center font-sans text-xl font-semibold text-foreground">
            {displayName}
          </Text>
          {/* Best-effort merchant cleanup can differ from the raw bank line —
              show both when they disagree so the statement match is obvious. */}
          {t.name !== displayName ? (
            <Text className="mt-0.5 text-center font-sans text-xs text-muted-foreground">
              On your statement: “{t.name}”
            </Text>
          ) : null}
          {/* Marketplace/merchant disambiguation (2026-07-21) — e.g. "via
              DoorDash" when Plaid's counterparties[] separates the actual
              merchant (Burger King) from the marketplace that processed the
              charge. Mirrors the web detail page. */}
          {marketplaceCaption ? (
            <Text className="mt-0.5 text-center font-sans text-xs text-muted-foreground">
              via {marketplaceCaption}
            </Text>
          ) : null}
          {/* Where the charge happened (2026-07-21, Plaid location). Absent
              for online purchases/transfers/manual rows/pre-migration syncs. */}
          {locationCaption ? (
            <Text className="mt-0.5 text-center font-sans text-xs text-muted-foreground">
              📍 {locationCaption}
            </Text>
          ) : null}
          {/* Online vs. in-store (2026-07-22, Plaid payment_channel). */}
          {channelCaption ? (
            <Text className="mt-0.5 text-center font-sans text-xs text-muted-foreground">
              {channelCaption}
            </Text>
          ) : null}
          <Text className="mt-1 font-sans text-sm text-muted-foreground">{formatFullDate(t)}</Text>
          {/* Merchant website (2026-07-21, Plaid website). */}
          {websiteHref ? (
            <Pressable
              accessibilityRole="link"
              onPress={() => void Linking.openURL(websiteHref)}
              hitSlop={8}
              className="mt-1 active:opacity-70"
            >
              <Text className="font-sans text-xs font-semibold text-primary">Visit website →</Text>
            </Pressable>
          ) : null}
        </View>

        {/* Account — the server-resolved account (name/mask/institution) wins;
            fall back to the accounts-list lookup for an older server. */}
        <Card style={{ marginBottom: 12 }}>
          <Text className="font-sans text-xs text-muted-foreground">Account</Text>
          <Text className="mt-1 font-sans text-base text-foreground">
            {t.account
              ? `${t.account.institutionName ?? t.account.name}${t.account.mask ? ` ••${t.account.mask}` : ""}`
              : account
                ? `${account.institutionName ?? account.name}${account.mask ? ` ••${account.mask}` : ""}`
                : "—"}
          </Text>
        </Card>

        {/* Category — hidden Change control when this transaction is split;
            the parent category is null by design and the split rows below
            carry the real breakdown. */}
        <Card style={{ marginBottom: 12 }}>
          <Text className="font-sans text-xs text-muted-foreground">Category</Text>
          {hasSplits ? (
            <View className="mt-2 flex-row items-center gap-2">
              <Text className="text-xl">💳</Text>
              <Badge label="Split across categories" variant="info" size="md" />
            </View>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Change category"
              onPress={() => setPickerOpen(true)}
              className="mt-2 flex-row items-center justify-between active:opacity-70"
              style={{ minHeight: MIN_TOUCH_TARGET }}
            >
              <View className="flex-row items-center gap-2">
                <Text className="text-xl">{category?.icon ?? "💳"}</Text>
                <Badge
                  label={category?.name ?? "Uncategorized"}
                  variant={category ? "info" : "warning"}
                  size="md"
                />
              </View>
              <Text className="font-sans text-sm font-semibold text-primary">Change</Text>
            </Pressable>
          )}
          <Text className="mt-2 font-sans text-xs text-muted-foreground">
            {hasSplits
              ? "This transaction is split; its category comes from the split rows."
              : categoryCaption(!!category, t.categorySource, t.aiConfidence)}
          </Text>
          {!hasSplits && category ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Always use ${category.name} for ${t.merchantName ?? t.name}`}
              disabled={update.isPending}
              onPress={() => update.mutate({ categoryId: category.id, createRule: true })}
              className="mt-2 active:opacity-70"
              style={{ minHeight: MIN_TOUCH_TARGET, justifyContent: "center" }}
            >
              <Text className="font-sans text-sm font-semibold text-primary">
                Always use this category for {t.merchantName ?? t.name}
              </Text>
              <Text className="mt-0.5 font-sans text-xs text-muted-foreground">
                Creates a rule and re-categorizes matching transactions. Variety
                stores like Amazon are skipped — assign those each time.
              </Text>
            </Pressable>
          ) : null}
        </Card>

        {/* Method bucket assignment (mapping-table methods only — the card
            renders nothing for plan-ahead/PYF/no-method). Mirrors the web
            transactions-list chip; manual wins over AI. */}
        <MethodBucketCard
          transactionId={t.id}
          currentName={t.methodBucket ?? null}
          currentId={t.methodBucketId ?? null}
          categoryId={t.categoryId}
          categoryName={category?.name ?? null}
          merchant={t.merchantName ?? t.name}
        />

        {/* Note */}
        <Card style={{ marginBottom: 12 }}>
          <Text className="mb-2 font-sans text-xs text-muted-foreground">Note</Text>
          <Input
            multiline
            placeholder="Add a note..."
            value={noteDraft ?? t.notes ?? ""}
            maxLength={NOTE_LIMIT}
            autoCapitalize="sentences"
            onChangeText={setNoteDraft}
            onBlur={() => {
              if (noteDraft !== null && noteDraft !== (t.notes ?? "")) {
                update.mutate({ notes: noteDraft });
              }
              setNoteDraft(null);
            }}
            style={{ minHeight: 72, textAlignVertical: "top", paddingTop: 10 }}
          />
          <Text className="mt-1 self-end font-sans text-xs text-muted-foreground">
            {(noteDraft ?? t.notes ?? "").length}/{NOTE_LIMIT}
          </Text>
        </Card>

        {/* Splits — a non-empty list means the parent categoryId is null by
            design (handled above in the Category card). */}
        {hasSplits ? (
          <Card style={{ marginBottom: 12 }}>
            <Text className="mb-2 font-sans text-xs text-muted-foreground">Split across categories</Text>
            <View className="gap-3">
              {(t.splits ?? []).map((s) => (
                <View key={s.id}>
                  <View className="flex-row items-center justify-between">
                    <View className="mr-2 flex-1 flex-row items-center gap-2">
                      <Text className="text-lg">{s.categoryIcon ?? "💳"}</Text>
                      <Text className="flex-1 font-sans text-sm text-foreground" numberOfLines={1}>
                        {s.categoryName ?? "Uncategorized"}
                      </Text>
                    </View>
                    <CurrencyDisplay amountCents={-s.amountCents} size="sm" />
                  </View>
                  {s.note ? (
                    <Text className="mt-0.5 font-sans text-xs text-muted-foreground">{s.note}</Text>
                  ) : null}
                </View>
              ))}
            </View>
          </Card>
        ) : null}

        {/* Transfer pairing — this row is one leg of a detected account-to-
            account transfer. The counterpart is a live link when it's still
            around (it may have been deleted). */}
        {t.transferPair ? (
          <Card style={{ marginBottom: 12 }}>
            <Text className="font-sans text-sm font-semibold text-foreground">
              {t.transferPair.status === "confirmed" ? "Transfer between your accounts" : "Looks like a transfer"}
            </Text>
            <Text className="mt-1 font-sans text-sm text-muted-foreground">
              {t.transferPair.direction === "out"
                ? "Money moved out of this account."
                : "Money moved into this account."}
            </Text>
            {t.transferPair.counterpart ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="View the other leg of this transfer"
                onPress={() => router.push(`/(app)/transactions/${t.transferPair!.counterpart!.id}`)}
                className="mt-2 flex-row items-center active:opacity-70"
                style={{ minHeight: MIN_TOUCH_TARGET }}
              >
                <Text className="flex-1 font-sans text-sm font-medium text-primary">
                  Other leg: {t.transferPair.counterpart.name}
                  {t.transferPair.counterpart.accountName ? ` · ${t.transferPair.counterpart.accountName}` : ""}
                  {" · "}
                  {formatDate(t.transferPair.counterpart.date, "short")}
                </Text>
              </Pressable>
            ) : null}
          </Card>
        ) : null}

        {/* Recurring — the stored Plaid stream (Plus only) wins with real
            cadence/amount/next-date; everyone else gets the plain heuristic
            badge. Copy is factual only — no advice/hype (project rule). */}
        {t.recurringStream ? (
          <Card style={{ marginBottom: 12 }}>
            <Text className="font-sans text-sm font-semibold text-foreground">
              ↻ Recurring {t.recurringStream.streamType === "inflow" ? "income" : "charge"}
            </Text>
            <Text className="mt-1 font-sans text-sm text-muted-foreground">
              Usually about {formatCurrency(t.recurringStream.averageAmountCents)}{" "}
              {frequencyLabel(t.recurringStream.frequency)}
            </Text>
            {t.recurringStream.nextDate ? (
              <Text className="mt-1 font-sans text-xs text-muted-foreground">
                Next expected: {formatDate(t.recurringStream.nextDate, "medium")}
              </Text>
            ) : null}
            {/* Expense-only cross-link (income has no place in Subscriptions). */}
            {t.amountCents > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="View in Subscriptions"
                onPress={() => router.push("/(app)/subscriptions")}
                className="mt-2 flex-row items-center active:opacity-70"
                style={{ minHeight: MIN_TOUCH_TARGET }}
              >
                <Text className="font-sans text-sm font-semibold text-primary">View in Subscriptions →</Text>
              </Pressable>
            ) : null}
          </Card>
        ) : t.isRecurring ? (
          <Card style={{ marginBottom: 12 }}>
            <Text className="font-sans text-sm text-foreground">↻ This merchant charges you regularly.</Text>
            {t.amountCents > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="View in Subscriptions"
                onPress={() => router.push("/(app)/subscriptions")}
                className="mt-2 flex-row items-center active:opacity-70"
                style={{ minHeight: MIN_TOUCH_TARGET }}
              >
                <Text className="font-sans text-sm font-semibold text-primary">View in Subscriptions →</Text>
              </Pressable>
            ) : null}
          </Card>
        ) : null}

        {/* Merchant history — same-merchant rollup over the trailing window,
            household-scoped. Absent for a merchant with no other rows. */}
        {t.merchantHistory ? (
          <Card style={{ marginBottom: 12 }}>
            <Text className="font-sans text-sm font-semibold text-foreground">
              History with {t.merchantHistory.merchantLabel}
            </Text>
            <Text className="mt-1 font-sans text-xs text-muted-foreground">
              {t.merchantHistory.count} transactions in the last {t.merchantHistory.windowMonths} months ·{" "}
              {formatCurrency(t.merchantHistory.spendCents)} total
              {merchantAvgCents !== null ? ` · ~${formatCurrency(merchantAvgCents)}/mo` : ""}
            </Text>
            {/* Merchant spend mini-chart — 12 zero-filled monthly bars, plain
                Views (no chart lib). Only when there's enough signal to chart
                (≥2 active months). */}
            {showMerchantChart ? (
              <View style={{ marginTop: 12 }}>
                <View style={{ flexDirection: "row", alignItems: "flex-end", height: 56, gap: 3 }}>
                  {merchantBars.map((b) => (
                    <View
                      key={b.key}
                      style={{
                        flex: 1,
                        borderTopLeftRadius: 3,
                        borderTopRightRadius: 3,
                        height: Math.max(3, (b.spendCents / merchantMaxSpendCents) * 56),
                        backgroundColor: b.spendCents > 0 ? colors.primary : colors.muted,
                      }}
                    />
                  ))}
                </View>
                <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 4 }}>
                  <Text className="font-sans text-xs text-muted-foreground">
                    {monthAbbrev(merchantBars[0]!.key)}
                  </Text>
                  <Text className="font-sans text-xs text-muted-foreground">
                    {monthAbbrev(merchantBars[merchantBars.length - 1]!.key)}
                  </Text>
                </View>
              </View>
            ) : null}
            <View className="mt-3 gap-1">
              {t.merchantHistory.recent.slice(0, 5).map((r) => (
                <Pressable
                  key={r.id}
                  accessibilityRole="button"
                  accessibilityLabel={`View transaction from ${formatDate(r.date, "short")}`}
                  onPress={() => router.push(`/(app)/transactions/${r.id}`)}
                  className="flex-row items-center justify-between active:opacity-70"
                  style={{ minHeight: MIN_TOUCH_TARGET }}
                >
                  <View className="flex-row items-center gap-2">
                    <Text className="font-sans text-sm text-foreground">{formatDate(r.date, "short")}</Text>
                    {r.pending ? <Badge label="Pending" variant="warning" /> : null}
                  </View>
                  <CurrencyDisplay amountCents={-r.amountCents} size="sm" />
                </Pressable>
              ))}
            </View>
          </Card>
        ) : null}

        {/* Receipts (migration 0137) — hidden entirely on an older server
            that predates the field (t.attachments === undefined; it can't
            accept uploads either way). Present as [] still renders the card
            so the Add tile shows. */}
        {t.attachments !== undefined ? (
          <Card style={{ marginBottom: 12 }}>
            <Text className="mb-3 font-sans text-sm font-semibold text-foreground">Receipts</Text>
            <View className="flex-row flex-wrap gap-3">
              {attachmentList.map((att) => {
                const isPdf = att.contentType === "application/pdf";
                const source = attachmentSourcesQuery.data?.[att.id];
                return (
                  <View key={att.id} style={{ width: 72 }}>
                    <View>
                      {isPdf ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Open ${att.filename}`}
                          disabled={openingPdfId === att.id}
                          onPress={() => void openPdfAttachment(att.id, att.filename)}
                          className="items-center justify-center active:opacity-70"
                          style={{
                            width: 72,
                            height: 72,
                            borderRadius: 12,
                            backgroundColor: colors.muted,
                            opacity: openingPdfId === att.id ? 0.5 : 1,
                          }}
                        >
                          <Text style={{ fontSize: 28 }}>📄</Text>
                        </Pressable>
                      ) : (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`View receipt ${att.filename}`}
                          onPress={() => setViewerAttachment(att)}
                          className="active:opacity-70"
                          style={{
                            width: 72,
                            height: 72,
                            borderRadius: 12,
                            overflow: "hidden",
                            backgroundColor: colors.muted,
                          }}
                        >
                          {source ? (
                            <Image source={source} style={{ width: 72, height: 72 }} contentFit="cover" />
                          ) : null}
                        </Pressable>
                      )}
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Remove ${att.filename}`}
                        disabled={deleteAttachmentMutation.isPending}
                        onPress={() => setDeleteAttachmentId(att.id)}
                        hitSlop={12}
                        className="items-center justify-center active:opacity-70"
                        style={{
                          position: "absolute",
                          top: -8,
                          right: -8,
                          width: 24,
                          height: 24,
                          borderRadius: 12,
                          backgroundColor: colors.foreground,
                        }}
                      >
                        <Text style={{ color: colors.background, fontSize: 13, fontWeight: "700", lineHeight: 13 }}>
                          ×
                        </Text>
                      </Pressable>
                    </View>
                    {isPdf ? (
                      <Text
                        numberOfLines={1}
                        className="mt-1 text-center font-sans text-muted-foreground"
                        style={{ fontSize: 11 }}
                      >
                        {att.filename}
                      </Text>
                    ) : null}
                  </View>
                );
              })}
              {attachmentList.length < MAX_ATTACHMENTS ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Add a receipt"
                  disabled={uploadAttachmentMutation.isPending}
                  // Camera option only when the RUNNING native build carries
                  // the permission strings; otherwise straight to the library
                  // (no ActionSheet), exactly like before.
                  onPress={() =>
                    cameraCaptureAvailable() ? setAddReceiptSheetOpen(true) : void pickReceipt()
                  }
                  className="items-center justify-center active:opacity-70"
                  style={{
                    width: 72,
                    height: 72,
                    borderRadius: 12,
                    borderWidth: 1.5,
                    borderStyle: "dashed",
                    borderColor: colors.border,
                    opacity: uploadAttachmentMutation.isPending ? 0.5 : 1,
                  }}
                >
                  <Text style={{ fontSize: 20, color: colors.mutedForeground }}>+</Text>
                  <Text className="mt-0.5 font-sans text-muted-foreground" style={{ fontSize: 11 }}>
                    {uploadAttachmentMutation.isPending ? "Adding…" : "Add"}
                  </Text>
                </Pressable>
              ) : null}
            </View>

            {/* What the button actually does — receipts aren't just storage.
                Shown only before the first attachment so the section stays
                compact once tiles exist. AI reading is Plus-gated server-side
                (402 plus_required surfaces via attachmentErrorMessage). */}
            {attachmentList.length === 0 ? (
              <Text className="mt-2 font-sans text-xs text-muted-foreground">
                Snap or upload a receipt to keep with this transaction. On Compound Plus,
                it&apos;s read automatically — merchant, total, and line items — to suggest a
                category or split. Nothing is applied without your tap.
              </Text>
            ) : null}

            {/* Receipt intelligence (0138) — per-attachment extraction
                insights under the tiles. SUGGESTIONS ONLY: nothing is ever
                auto-applied, the user taps (specs contract). skipped_opt_out
                and unsupported render nothing extra. Copy is factual only. */}
            {attachmentList.map((att) => {
              const ex = att.extraction;
              const isImage = att.contentType !== "application/pdf";
              // Pre-0138 upload (no extraction field) or a transient failure
              // — offer a manual scan. Images only (PDFs stay unsupported).
              if ((!ex || ex.status === "failed") && isImage) {
                const scanning =
                  scanAttachmentMutation.isPending && scanAttachmentMutation.variables === att.id;
                return (
                  <Pressable
                    key={`${att.id}-scan`}
                    accessibilityRole="button"
                    accessibilityLabel={`Scan receipt ${att.filename}`}
                    disabled={scanAttachmentMutation.isPending}
                    onPress={() => scanAttachmentMutation.mutate(att.id)}
                    className="mt-2 active:opacity-70"
                    style={{ minHeight: MIN_TOUCH_TARGET, justifyContent: "center" }}
                  >
                    <Text className="font-sans text-sm font-semibold text-primary">
                      {scanning ? "Scanning…" : "Scan receipt"}
                    </Text>
                  </Pressable>
                );
              }
              if (ex?.status === "pending") {
                return (
                  <Text
                    key={`${att.id}-pending`}
                    className="mt-2 font-sans text-xs text-muted-foreground"
                  >
                    {pendingLabel}
                  </Text>
                );
              }
              if (ex?.status !== "done") return null;
              const items = ex.items ?? [];
              const showAll = !!showAllItemsFor[att.id];
              const visibleItems = showAll ? items : items.slice(0, 6);
              const suggested = ex.suggestedCategory ?? null;
              const split = ex.suggestedSplit ?? null;
              return (
                <View key={`${att.id}-insights`} className="mt-3 border-t border-border pt-3">
                  <Text className="font-sans text-sm font-semibold text-foreground">
                    Receipt: {ex.merchant ?? att.filename}
                    {ex.totalCents ? ` · ${formatCurrency(ex.totalCents)}` : ""}
                  </Text>
                  {ex.totalMatch === true ? (
                    <Text className="mt-0.5 font-sans text-xs text-primary">
                      ✓ matches this charge
                    </Text>
                  ) : ex.totalMatch === false ? (
                    // Factual line only — no advice/judgment (project rule).
                    <Text className="mt-0.5 font-sans text-xs" style={{ color: colors.warning }}>
                      Receipt total differs from this charge.
                    </Text>
                  ) : null}
                  {visibleItems.length > 0 ? (
                    <View className="mt-2 gap-1.5">
                      {visibleItems.map((item, i) => (
                        <View
                          key={`${att.id}-item-${i}`}
                          className="flex-row items-center justify-between"
                        >
                          <View className="mr-2 flex-1">
                            <Text className="font-sans text-sm text-foreground" numberOfLines={1}>
                              {item.name}
                            </Text>
                            {/* Editable tag (2026-07-16): tap to correct the
                                model's guess. `index` missing (older server)
                                degrades to the read-only label. */}
                            {typeof item.index === "number" ? (
                              <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={
                                  item.categoryName
                                    ? `Change category for ${item.name}, currently ${item.categoryName}`
                                    : `Set category for ${item.name}`
                                }
                                hitSlop={10}
                                disabled={itemCategoryMutation.isPending}
                                onPress={() =>
                                  setItemPickerTarget({
                                    attachmentId: att.id,
                                    index: item.index as number,
                                    categoryId: item.categoryId,
                                  })
                                }
                                className="self-start active:opacity-70"
                              >
                                <Text
                                  className={
                                    item.categoryName
                                      ? "font-sans text-xs text-muted-foreground underline"
                                      : "font-sans text-xs font-semibold text-primary"
                                  }
                                >
                                  {item.categoryName ?? "Set category"}
                                </Text>
                              </Pressable>
                            ) : item.categoryName ? (
                              <Text className="font-sans text-xs text-muted-foreground">
                                {item.categoryName}
                              </Text>
                            ) : null}
                          </View>
                          <CurrencyDisplay amountCents={item.amountCents} size="sm" />
                        </View>
                      ))}
                      {items.length > 6 && !showAll ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Show all ${items.length} items`}
                          onPress={() => setShowAllItemsFor((prev) => ({ ...prev, [att.id]: true }))}
                          className="active:opacity-70"
                          style={{ minHeight: MIN_TOUCH_TARGET, justifyContent: "center" }}
                        >
                          <Text className="font-sans text-sm font-semibold text-primary">
                            Show all {items.length}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  ) : null}
                  {/* Category suggestion — never when a split suggestion also
                      exists (the split rows carry their own categories). */}
                  {suggested && !split ? (
                    <View className="mt-2">
                      <Text className="font-sans text-sm text-foreground">
                        Looks like {suggested.name}
                      </Text>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`Set category to ${suggested.name}`}
                        disabled={update.isPending}
                        onPress={() => update.mutate({ categoryId: suggested.id })}
                        className="active:opacity-70"
                        style={{ minHeight: MIN_TOUCH_TARGET, justifyContent: "center" }}
                      >
                        <Text className="font-sans text-sm font-semibold text-primary">
                          Set category
                        </Text>
                      </Pressable>
                    </View>
                  ) : null}
                  {/* Split suggestion — READ-ONLY on mobile: split editing is
                      a documented web-only non-goal (web-parity-gaps.md), so
                      there is deliberately no apply path here. */}
                  {split && split.length > 0 ? (
                    <View className="mt-2">
                      <Text className="font-sans text-sm text-foreground">
                        This receipt spans {split.length} categories:
                      </Text>
                      <View className="mt-1 gap-1">
                        {split.map((row, i) => (
                          <View
                            key={`${att.id}-split-${i}`}
                            className="flex-row items-center justify-between"
                          >
                            <Text
                              className="mr-2 flex-1 font-sans text-sm text-foreground"
                              numberOfLines={1}
                            >
                              {row.categoryName ?? "Uncategorized"}
                            </Text>
                            <CurrencyDisplay amountCents={row.amountCents} size="sm" />
                          </View>
                        ))}
                      </View>
                      <Text className="mt-1 font-sans text-xs text-muted-foreground">
                        Apply the split from the web app.
                      </Text>
                    </View>
                  ) : null}
                </View>
              );
            })}
          </Card>
        ) : null}

        {/* HSA vault (migration 0144, Compound Plus) — tag this settled
            expense as an HSA-reimbursable claim. Hidden entirely on base
            tier and for non-qualifying transactions (income, still-pending,
            or already amount_cents <= 0). Mirrors web's HsaClaimCard. */}
        {showHsaSection ? (
          <Card style={{ marginBottom: 12 }}>
            <View className="mb-1 flex-row items-center justify-between gap-3">
              <Text className="font-sans text-sm font-semibold text-foreground">HSA vault</Text>
              {hsaClaim ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="View HSA vault"
                  onPress={() => router.push("/(app)/hsa")}
                  hitSlop={8}
                >
                  <Text className="font-sans text-xs font-semibold text-primary">View vault →</Text>
                </Pressable>
              ) : null}
            </View>

            {hsaClaim ? (
              <View className="flex-row items-center justify-between gap-3">
                <Text className="flex-1 font-sans text-sm text-foreground">
                  In HSA vault — <Text className="font-semibold">{formatCurrency(hsaClaim.amountCents)}</Text>{" "}
                  <Text className="text-muted-foreground">
                    · {hsaClaim.status === "reimbursed" ? "Reimbursed" : "Unreimbursed"}
                  </Text>
                </Text>
                <Button
                  variant="danger"
                  size="sm"
                  loading={removeHsaClaim.isPending}
                  onPress={() => setHsaRemoveConfirm(true)}
                >
                  Remove
                </Button>
              </View>
            ) : hsaFormOpen ? (
              <View className="gap-3">
                <Text className="font-sans text-xs text-muted-foreground">
                  Tag this expense as HSA-reimbursable so it shows up in your vault as a tax-free
                  withdrawal you can claim later.
                </Text>
                <CurrencyInput
                  label="Eligible amount"
                  valueCents={hsaAmountCents}
                  onChangeCents={setHsaAmountCents}
                  hint={`Up to ${formatCurrency(t.amountCents)} — lower it if only part of this charge was HSA-eligible.`}
                />
                <Input
                  label="Note (optional)"
                  value={hsaNote}
                  onChangeText={setHsaNote}
                  maxLength={500}
                  placeholder="e.g. Dependent's dentist visit"
                />
                {hsaAmountCents !== null && hsaAmountCents > t.amountCents ? (
                  <Text className="font-sans text-xs text-danger">
                    The eligible amount can&apos;t exceed the transaction amount.
                  </Text>
                ) : null}
                <View className="flex-row justify-end gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={tagHsa.isPending}
                    onPress={() => setHsaFormOpen(false)}
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    loading={tagHsa.isPending}
                    disabled={hsaAmountCents === null || hsaAmountCents <= 0 || hsaAmountCents > t.amountCents}
                    onPress={() => tagHsa.mutate()}
                  >
                    Add to vault
                  </Button>
                </View>
              </View>
            ) : (
              <View className="flex-row items-center justify-between gap-3">
                <Text className="flex-1 font-sans text-xs text-muted-foreground">
                  Track this expense as an HSA-reimbursable claim you can withdraw tax-free later.
                </Text>
                <Button
                  variant="secondary"
                  size="sm"
                  onPress={() => {
                    setHsaAmountCents(t.amountCents);
                    setHsaNote("");
                    setHsaFormOpen(true);
                  }}
                >
                  Add to HSA vault
                </Button>
              </View>
            )}
          </Card>
        ) : null}

        {/* Budget impact — hidden for one-offs, which don't count against the
            category envelope. */}
        {budgetPct !== null && category && isCurrentMonth && !t.excludedFromRate ? (
          <Card style={{ marginBottom: 12, backgroundColor: colors.muted }}>
            <Text className="font-sans text-sm text-foreground">
              This used {budgetPct}% of your {category.name} budget for {monthLabel(month)}.
            </Text>
          </Card>
        ) : null}

        {/* Flag (one-off — excluded from budget categories + savings rate).
            Expense-only: the flag is meaningless on income (income can't be
            marked), and dropping an income row from the savings-rate window
            corrupts the rate. Mirrors the web TransactionRow gate
            (t.amount_cents > 0); income is amountCents < 0. */}
        {t.amountCents > 0 ? (
          <Button
            variant="secondary"
            onPress={() => update.mutate({ excludedFromRate: !t.excludedFromRate })}
          >
            {t.excludedFromRate ? "Count this in my budget again" : "Mark as a one-off (kept out of budget)"}
          </Button>
        ) : null}

        {/* Edit details + Delete — manual transactions only (Plaid-synced rows
            are immutable), and owner-only: a household member can edit a
            sibling's metadata (category/note/one-off above) but not the core
            fields or delete their row, so hide both when `owner` is set (the
            server enforces this too). */}
        {t.isManual && !t.owner ? (
          <View className="mt-3 gap-2">
            <Button
              variant="secondary"
              onPress={() => {
                setEditName(t.name);
                setEditDate(parseApiDate(t.date));
                setEditAmountCents(Math.abs(t.amountCents));
                setEditIsIncome(t.amountCents < 0);
                setEditOpen(true);
              }}
            >
              Edit details
            </Button>
            <Button variant="danger" loading={remove.isPending} onPress={() => setConfirmDelete(true)}>
              Delete transaction
            </Button>
          </View>
        ) : null}
      </ScrollView>

      <CategoryPickerSheet
        isOpen={pickerOpen}
        selectedId={t.categoryId}
        onClose={() => setPickerOpen(false)}
        onSelect={(c: Category) => {
          setPickerOpen(false);
          update.mutate({ categoryId: c.id });
        }}
      />

      {/* Receipt item-tag editor (2026-07-16) — its own picker instance so
          the txn-category picker's state stays untouched. */}
      <CategoryPickerSheet
        isOpen={itemPickerTarget !== null}
        selectedId={itemPickerTarget?.categoryId ?? null}
        onClose={() => setItemPickerTarget(null)}
        onClear={() => {
          if (itemPickerTarget) itemCategoryMutation.mutate({ ...itemPickerTarget, categoryId: null });
          setItemPickerTarget(null);
        }}
        onSelect={(c: Category) => {
          if (itemPickerTarget) {
            itemCategoryMutation.mutate({
              attachmentId: itemPickerTarget.attachmentId,
              index: itemPickerTarget.index,
              categoryId: c.id,
            });
          }
          setItemPickerTarget(null);
        }}
      />

      <ActionSheet
        isOpen={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title={`Delete this transaction? "${t.merchantName ?? t.name}" will be removed permanently.`}
        actions={[
          {
            label: "Delete Transaction",
            variant: "danger",
            onPress: () => {
              setConfirmDelete(false);
              remove.mutate();
            },
          },
        ]}
      />

      {/* Remove HSA claim — the transaction + receipt are untouched, only the
          vault tag is removed. */}
      <ActionSheet
        isOpen={hsaRemoveConfirm}
        onClose={() => setHsaRemoveConfirm(false)}
        title="Remove this expense from your HSA vault? The transaction and any receipt are left untouched."
        actions={[
          {
            label: "Remove",
            variant: "danger",
            onPress: () => {
              setHsaRemoveConfirm(false);
              if (hsaClaim) removeHsaClaim.mutate(hsaClaim.id);
            },
          },
        ]}
      />

      {/* Manual core-field edit sheet (2026-07-15) — mirrors the manual-add
          sheet's Description/Amount/Expense-Income/Date fields. BottomSheet
          already renders its own <ToastOutlet /> (see components/ui/
          BottomSheet.tsx), so the has_splits/generic error toast from the
          `update` mutation's onError shows correctly on top of this sheet. */}
      <BottomSheet isOpen={editOpen} onClose={() => setEditOpen(false)} snapPoints={[0.6, 0.9]}>
        <ScrollView className="flex-1 px-4" keyboardShouldPersistTaps="handled">
          <Text className="mb-3 font-sans text-lg font-semibold text-foreground">Edit transaction</Text>
          <Input
            label="Description"
            value={editName}
            onChangeText={setEditName}
            placeholder="e.g. Farmers market"
            maxLength={200}
          />
          <View className="mt-3">
            <CurrencyInput label="Amount" valueCents={editAmountCents} onChangeCents={setEditAmountCents} />
          </View>
          <View className="mt-3 flex-row gap-2">
            <Chip label="Expense" selected={!editIsIncome} onPress={() => setEditIsIncome(false)} />
            <Chip label="Income" selected={editIsIncome} onPress={() => setEditIsIncome(true)} />
          </View>
          <View className="mt-4">
            <DateField label="Date" value={editDate} maximumDate={new Date()} onChange={setEditDate} />
          </View>
          <View className="mt-5 pb-8">
            <Button
              loading={update.isPending}
              disabled={editName.trim().length === 0 || !editAmountCents || editAmountCents <= 0}
              onPress={() => {
                update.mutate(
                  {
                    name: editName.trim(),
                    date: isoDate(editDate),
                    amount: (editAmountCents! / 100).toFixed(2),
                    isIncome: editIsIncome,
                  },
                  { onSuccess: () => setEditOpen(false) },
                );
              }}
            >
              Save changes
            </Button>
          </View>
        </ScrollView>
      </BottomSheet>

      {/* Add-receipt source picker — only reachable when the running native
          build carries the camera permission strings (cameraCaptureAvailable);
          otherwise the Add tile launches the library directly, no sheet. */}
      <ActionSheet
        isOpen={addReceiptSheetOpen}
        onClose={() => setAddReceiptSheetOpen(false)}
        title="Add a receipt"
        actions={[
          { label: "Take photo", onPress: () => void takeReceiptPhoto() },
          { label: "Choose from library", onPress: () => void pickReceipt() },
        ]}
      />

      <ActionSheet
        isOpen={deleteAttachmentId !== null}
        onClose={() => setDeleteAttachmentId(null)}
        title="Remove this receipt?"
        actions={[
          {
            label: "Remove Receipt",
            variant: "danger",
            onPress: () => {
              if (deleteAttachmentId) deleteAttachmentMutation.mutate(deleteAttachmentId);
              setDeleteAttachmentId(null);
            },
          },
        ]}
      />

      {/* Full-size receipt viewer — a plain full-screen Modal rather than
          BottomSheet (a bottom-anchored sheet reads oddly for "look at this
          photo"); pinch-zoom isn't required per spec. Tapping anywhere
          (image or backdrop) closes it. Renders its own <ToastOutlet />
          per the native-Modal rule (components/ui/Toast.tsx doc comment) so
          an upload/delete toast fired while this is open is still visible. */}
      <Modal
        visible={viewerAttachment !== null}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setViewerAttachment(null)}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close receipt viewer"
          onPress={() => setViewerAttachment(null)}
          style={{
            flex: 1,
            backgroundColor: colors.backdrop,
            alignItems: "center",
            justifyContent: "center",
            padding: 24,
          }}
        >
          {viewerSource ? (
            <Image
              source={viewerSource}
              style={{ width: "100%", height: "80%", borderRadius: 12 }}
              contentFit="contain"
            />
          ) : null}
        </Pressable>
        <ToastOutlet />
      </Modal>
    </Screen>
  );
}
