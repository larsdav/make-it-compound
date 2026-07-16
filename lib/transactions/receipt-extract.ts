/**
 * Receipt intelligence (2026-07-15) — ONE Workers-AI vision pass per uploaded
 * receipt image, whose stored extraction powers three read-time features:
 *
 *   1. SPLIT SUGGESTION — line items grouped by ledger category, scaled so
 *      the rows sum EXACTLY to the transaction amount (tax/tip distributed
 *      pro-rata) and ready for the existing splitTransaction action.
 *   2. CATEGORY SUGGESTION — when one category dominates the item value
 *      (≥80%), offer it for the whole transaction. This is the sanctioned
 *      per-transaction answer for "everything-store" merchants
 *      (Amazon/Walmart/…), which must never get blanket automap rules
 *      (specs/transactions-and-categorization.md) — a receipt says what THIS
 *      purchase actually was. SUGGESTION ONLY: nothing is ever auto-applied;
 *      the user taps, manual always wins.
 *   3. VERIFY — the extracted total vs the charge (mismatch is surfaced as a
 *      factual line, e.g. tip added or wrong receipt attached).
 *
 * Contracts honored:
 *   • AI opt-out: skipped (status `skipped_opt_out`, receipts stay dumb
 *     attachments) when EITHER the uploader OR the transaction owner has
 *     opted out — both parties' data feeds the prompt.
 *   • Budget breaker: the model call runs under withAiBudget
 *     ("receipt-extract"); exhausted budget → status `failed` (retryable via
 *     POST /api/attachments/[id]/extract).
 *   • PDFs and non-receipt images → `unsupported` (vision models read
 *     images; a PDF page-render pipeline is deliberately out of v1 scope).
 *   • Suggestions are DERIVED at read time from the stored extraction —
 *     pure, deterministic, unit-tested math (`computeReceiptSuggestions`).
 */

import { z } from "zod";
import type { CompoundEnv } from "@/lib/db/env";
import { withAiBudget } from "@/lib/ai/budget";
import { isAiOptedOut } from "@/lib/ai/opt-out";
import { extractFirstJsonObject } from "@/lib/ai/json";
import { getAttachmentBody, type AttachmentMeta } from "@/lib/transactions/attachments";
import type { CategoryLite } from "@/lib/categories-cache";
import type { TransactionDetailResponse } from "@/schemas/api/responses";
import { logger } from "@/lib/log";

const log = logger.child({ module: "transactions.receipt-extract" });

/** Model ladder for OCR reliability: strongest multimodal first, proven
 *  vision fallback second. Each candidate gets one parse retry; the first
 *  zod-valid extraction wins. Both run under the same budget feature. */
export const RECEIPT_VISION_MODELS = [
  "@cf/meta/llama-4-scout-17b-16e-instruct",
  "@cf/meta/llama-3.2-11b-vision-instruct",
] as const;

/** Digital-PDF path (2026-07-15b): the pdf's TEXT layer goes to a text-only
 *  prompt. Scout ONLY — the 8B fallback proved unreliable on item AMOUNTS
 *  (10×-different prices across two runs on the same PDF), loops until
 *  max_tokens (billing every wasted token), and its answers were arithmetic-
 *  stripped on every observed run; if Scout errors, the raster→vision
 *  fallback is the better second opinion anyway (removed 2026-07-15). */
export const RECEIPT_TEXT_MODELS = [
  "@cf/meta/llama-4-scout-17b-16e-instruct",
] as const;

/** Summary lines are never purchased items — models return them as items
 *  anyway (doubling the items sum past the arithmetic gate), and they must
 *  not count as "priced item lines" when judging a PDF text layer. */
const SUMMARY_ROW = /\b(sub\s?total|sales tax|total|tip|change due|credit|you saved|balance due)\b/i;

const MONEY_TOKEN = /\$\s?\d[\d,]*\.\d{2}/;

/**
 * How many lines of a PDF text layer look like a PRICED PURCHASE ITEM
 * (alpha name + $-amount on one line, not a summary row). Broken-font
 * print-to-PDFs (the Costco case) keep their summary block but lose every
 * item price — so this decides the modality upfront: ≥2 priced item lines
 * → the cheap text model can work; fewer → the text ladder is doomed, go
 * straight to raster→vision and spend ZERO text-model calls.
 */
export function pricedItemLineCount(text: string): number {
  let n = 0;
  for (const line of text.split("\n")) {
    if (!MONEY_TOKEN.test(line)) continue;
    if (SUMMARY_ROW.test(line)) continue;
    if ((line.match(/[A-Za-z]/g)?.length ?? 0) < 4) continue;
    n++;
  }
  return n;
}

/** Model output, zod-clamped. Money is integer CENTS everywhere. */
const extractionSchema = z.object({
  isReceipt: z.boolean(),
  merchant:  z.string().max(120).nullish(),
  /** YYYY-MM-DD when legible. */
  date:      z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  totalCents: z.number().int().min(0).max(100_000_000).nullish(),
  taxCents:   z.number().int().min(0).max(100_000_000).nullish(),
  items: z.array(z.object({
    name:       z.string().min(1).max(120),
    amountCents: z.number().int().min(0).max(100_000_000),
    /** One of the category names offered in the prompt, or null. */
    category:   z.string().max(80).nullish(),
  })).max(40).default([]),
});
export type ReceiptExtraction = z.infer<typeof extractionSchema>;

export type ExtractionStatus = "pending" | "done" | "failed" | "skipped_opt_out" | "unsupported";

/** Chunked base64 (String.fromCharCode has arg-count limits on big arrays). */
function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

/** Read-time suggestion bundle derived from a stored extraction. */
export interface ReceiptSuggestions {
  /** Items with the model's category guess resolved to a ledger category.
   *  `index` is the item's position in the STORED extraction (not this
   *  filtered list) — the handle `setStoredItemCategory` edits by. */
  items: { index: number; name: string; amountCents: number; categoryId: string | null; categoryName: string | null }[];
  /** True/false when the extraction carried a total; null when it didn't. */
  totalMatch: boolean | null;
  suggestedCategory: { id: string; name: string } | null;
  /** Rows sum EXACTLY to |txn amount|; null when no confident multi-category split. */
  suggestedSplit: { categoryId: string | null; categoryName: string | null; amountCents: number }[] | null;
}

/**
 * Rasterize a PDF's FIRST PAGE to a PNG via Cloudflare Browser Rendering —
 * the fallback for PDFs whose text layer is unusable (broken font
 * encodings drop the price column entirely; scanned PDFs have no text at
 * all). Headless Chrome can't display PDFs natively, so the screenshot
 * target is a tiny HTML page that renders page 1 onto a canvas with pdf.js
 * and then appends a #done marker the API waits for. The PNG feeds the
 * SAME vision ladder as a photographed receipt — pixels always carry the
 * prices. Best-effort: any failure returns null (caller degrades).
 */
async function rasterizePdfFirstPage(
  env: CompoundEnv,
  pdfBytes: Uint8Array,
  attachmentId: string,
): Promise<Uint8Array | null> {
  const accountId = (env as unknown as { CLOUDFLARE_ACCOUNT_ID?: string }).CLOUDFLARE_ACCOUNT_ID;
  const apiToken = (env as unknown as { CLOUDFLARE_API_TOKEN?: string }).CLOUDFLARE_API_TOKEN;
  if (!accountId || !apiToken) return null;

  const b64 = toBase64(pdfBytes);

  const PDFJS = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174";
  // Three hard-won rules in this page (2026-07-15, the "confident blank"
  // incident — the model was sent an empty white screenshot and correctly
  // answered isReceipt:false, which persisted as `unsupported`):
  //  1. FAILURE MUST NOT PLANT #done. The old catch still appended the
  //     marker, so a failed render screenshotted a blank page instead of
  //     timing out — waitForSelector's timeout → API error → null →
  //     `failed` (retryable) is the correct degrade.
  //  2. The pdf.js WORKER is preloaded as a plain <script> tag (defines the
  //     `pdfjsWorker` global that pdf.js's fake-worker path uses directly).
  //     Never load it via fetch()/Worker(): the rendered page has an OPAQUE
  //     origin, so fetch() of the CDN fails outright ("Failed to fetch" —
  //     verified against the live endpoint) and cross-origin Worker()
  //     construction is what failed intermittently in production. Classic
  //     script tags are exempt from both restrictions.
  //  3. Render up to 2 PAGES stacked (one canvas each, fullPage shot) —
  //     multi-page email receipts spill items + the tax/tip/total summary
  //     past page 1, so page 1 alone can't verify; page 3+ is card/legal
  //     boilerplate not worth the render time (the 3-page version blew the
  //     production render budget) or the vision-resolution cost.
  const html = `<!doctype html><html><body style="margin:0;background:#fff">
<script src="${PDFJS}/pdf.min.js"></script>
<script src="${PDFJS}/pdf.worker.min.js"></script>
<script>
pdfjsLib.GlobalWorkerOptions.workerSrc = "${PDFJS}/pdf.worker.min.js";
const raw = atob("${b64}");
const arr = new Uint8Array(raw.length);
for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
pdfjsLib.getDocument({ data: arr }).promise
  .then(async (pdf) => {
    const pages = Math.min(pdf.numPages, 2);
    for (let i = 1; i <= pages; i++) {
      const page = await pdf.getPage(i);
      const base = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: 1600 / base.width });
      const c = document.createElement("canvas");
      c.style.display = "block";
      c.width = vp.width; c.height = vp.height;
      document.body.appendChild(c);
      await page.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise;
    }
    const d = document.createElement("div"); d.id = "done"; document.body.appendChild(d);
  });
</script></body></html>`;

  try {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/browser-rendering/screenshot`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          html,
          viewport: { width: 1600, height: 2200 },
          // 45s: the multi-page canvas render took >25s in the production
          // browser cluster (422 timeout, 2026-07-15) while completing in
          // ~15s from a workstation — the render runs CONCURRENTLY with
          // the text ladder, so the generous ceiling costs nothing when
          // the text pass wins.
          waitForSelector: { selector: "#done", timeout: 45000 },
          screenshotOptions: { fullPage: true },
        }),
      },
    );
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      log.warn("pdf_raster_failed", { attachmentId, status: res.status, detail: detail.slice(0, 300) });
      await debugRasterFailure(accountId, apiToken, b64, PDFJS, attachmentId);
      return null;
    }
    return new Uint8Array(await res.arrayBuffer());
  } catch (err) {
    log.warn("pdf_raster_failed", { attachmentId, err });
    return null;
  }
}

/**
 * Post-mortem for a raster timeout: re-run the SAME pdf.js flow via the
 * /content endpoint with an instrumented page whose #done marker ALWAYS
 * appears carrying stage + error text, and log what the page reported —
 * a selector timeout alone can't distinguish "render slow" from "pdf.js
 * threw on line 1". Costs one extra render, only on the failure path.
 */
async function debugRasterFailure(
  accountId: string,
  apiToken: string,
  b64: string,
  pdfjsBase: string,
  attachmentId: string,
): Promise<void> {
  const html = `<!doctype html><html><body style="margin:0">
<script>window.__err="";window.onerror=function(m){window.__err+=" onerror:"+String(m).slice(0,200)};</script>
<script src="${pdfjsBase}/pdf.min.js"></script>
<script src="${pdfjsBase}/pdf.worker.min.js"></script>
<script>
(async () => {
  const d = document.createElement("div");
  let s = "lib:" + (typeof pdfjsLib) + " worker:" + (typeof pdfjsWorker);
  try {
    pdfjsLib.GlobalWorkerOptions.workerSrc = "${pdfjsBase}/pdf.worker.min.js";
    const raw = atob("${b64}");
    s += " b64:" + raw.length;
    const arr = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
    const pdf = await pdfjsLib.getDocument({ data: arr }).promise;
    s += " pages:" + pdf.numPages;
    const page = await pdf.getPage(1);
    const vp = page.getViewport({ scale: 400 / page.getViewport({ scale: 1 }).width });
    const c = document.createElement("canvas");
    c.width = vp.width; c.height = vp.height;
    await page.render({ canvasContext: c.getContext("2d"), viewport: vp }).promise;
    s += " render:ok";
  } catch (e) {
    s += " ERR:" + String((e && e.message) || e).slice(0, 300);
  }
  d.id = "done";
  d.textContent = s + (window.__err || "");
  document.body.appendChild(d);
})();
</script></body></html>`;
  try {
    const res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/browser-rendering/content`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ html, waitForSelector: { selector: "#done", timeout: 30000 } }),
      },
    );
    const text = await res.text().catch(() => "");
    const marker = /id="done"[^>]*>([^<]*)</.exec(text);
    log.warn("pdf_raster_debug", {
      attachmentId,
      status: res.status,
      marker: marker?.[1]?.slice(0, 600) ?? text.slice(-400),
    });
  } catch (err) {
    log.warn("pdf_raster_debug", { attachmentId, err });
  }
}

function buildPrompt(categoryNames: string[]): string {
  return [
    "You are reading a photo of a purchase receipt. Extract structured data.",
    "Respond with ONLY a JSON object, no prose, matching exactly:",
    '{"isReceipt": boolean, "merchant": string|null, "date": "YYYY-MM-DD"|null,',
    ' "totalCents": integer|null, "taxCents": integer|null,',
    ' "items": [{"name": string, "amountCents": integer, "category": string|null}]}',
    "Rules:",
    "- All money is integer CENTS (e.g. $12.34 -> 1234).",
    "- items: each purchased line item with its price. Skip subtotal/tax/total/tip/change lines.",
    "- An item's amountCents comes from its PRICE — the $-prefixed money amount (e.g. $27.49 -> 2749).",
    "  Package size / quantity lines like '82 x 1.31 kg', '18 x 11.5 fl oz', '2 oz, 40-count' are",
    "  NEVER prices — never compute an amount from sizes, weights, or counts.",
    "- Sanity-check yourself: the item amounts should add up to roughly the receipt's subtotal.",
    "- Negative or discount lines: subtract from the related item if obvious, otherwise skip.",
    "- category: pick the best fit for each item from this exact list, or null if none fits:",
    `  ${categoryNames.join(", ")}`,
    '- If the image is not a purchase receipt at all: {"isReceipt": false, "merchant": null, "date": null, "totalCents": null, "taxCents": null, "items": []}',
    "- Output the JSON object EXACTLY ONCE. Stop after its closing brace — no repetition, no commentary.",
  ].join("\n");
}

/**
 * Run the vision pass for one attachment and persist status + extraction.
 * Fire-and-forget from the upload route (waitUntil) or awaited by the
 * manual re-extract route. Never throws.
 */
export async function runReceiptExtraction(
  env: CompoundEnv,
  args: {
    attachmentId: string;
    r2Key: string;
    contentType: string;
    uploaderId: string;
    /** Equals uploaderId for inbox receipts (no transaction yet). */
    txnOwnerId: string;
    /** Active picker categories (names offered to the model). */
    categories: CategoryLite[];
    /** Which store the status/extraction persist to. Default: attachments.
     *  Fixed identifiers, never interpolated user input. */
    table?: "transaction_attachments" | "receipt_inbox";
    /** In-process PDF text extractor — provided when running ON the consumer
     *  (a Worker cannot fetch its own hostname, so the HTTP hop only works
     *  cross-worker). Never referenced on the main worker, keeping unpdf out
     *  of its bundle. */
    extractPdfTextLocal?: (bytes: Uint8Array) => Promise<string | null>;
  },
): Promise<ExtractionStatus> {
  const { attachmentId } = args;
  const table = args.table ?? "transaction_attachments";
  const setStatus = async (status: ExtractionStatus, json?: ReceiptExtraction) => {
    await env.DB_CORE
      .prepare(`UPDATE ${table} SET extraction_status = ?, extraction_json = ? WHERE id = ?`)
      .bind(status, json ? JSON.stringify(json) : null, attachmentId)
      .run()
      .catch((err) => log.error("extract_status_write_failed", { attachmentId, table, err }));
    return status;
  };

  try {
    const isPdf = args.contentType === "application/pdf";
    if (!args.contentType.startsWith("image/") && !isPdf) return await setStatus("unsupported");

    // Opt-out: both parties' data feeds the prompt (uploader's image, the
    // owner's ledger row context downstream) — either flag skips.
    const [uploaderOut, ownerOut] = await Promise.all([
      isAiOptedOut(args.uploaderId, env).catch(() => false),
      args.txnOwnerId === args.uploaderId
        ? Promise.resolve(false)
        : isAiOptedOut(args.txnOwnerId, env).catch(() => false),
    ]);
    if (uploaderOut || ownerOut) return await setStatus("skipped_opt_out");

    const body = await getAttachmentBody(env, args.r2Key);
    if (!body) return await setStatus("failed");
    const bytes = new Uint8Array(await body.arrayBuffer());

    const categoryNames = args.categories
      .filter((c) => !c.is_income)
      .slice(0, 50)
      .map((c) => c.name);

    // PDFs (2026-07-15b): DIGITAL PDFs (emailed receipts/invoices) carry a
    // text layer — extract it and run the CHEAP TEXT model instead of
    // vision: faster and more accurate than OCR'ing a render. The pdf.js
    // build (`unpdf`) is too heavy for THIS worker's 10 MiB script limit
    // (bundling it silently failed two deploys), so extraction runs on the
    // CONSUMER worker via the x-jobs-secret internal channel — same pattern
    // as lib/notifications' /__notify-internal. Scanned-image PDFs (no
    // meaningful text layer) stay `unsupported` — the UI says so and
    // suggests a photo.
    let pdfText: string | null = null;
    if (isPdf && args.extractPdfTextLocal) {
      try {
        // COPY the bytes: pdf.js transfers (detaches) the buffer it's
        // given, so passing `bytes` itself leaves a ZERO-LENGTH view for
        // the raster fallback below — every production raster rendered an
        // empty PDF while workstation repros (fresh bytes) worked
        // (2026-07-15, found via the pdf_raster_debug post-mortem).
        pdfText = await args.extractPdfTextLocal(bytes.slice());
      } catch (err) {
        log.warn("pdf_text_extract_failed", { attachmentId, err });
      }
    } else if (isPdf) {
      try {
        const consumerUrl = (env as unknown as { CONSUMER_WORKER_URL?: string }).CONSUMER_WORKER_URL;
        const secret = (env as unknown as { JOBS_TRIGGER_SECRET?: string }).JOBS_TRIGGER_SECRET;
        if (consumerUrl && secret) {
          const res = await fetch(`${consumerUrl}/__extract-pdf-text`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-jobs-secret": secret },
            body: JSON.stringify({ r2Key: args.r2Key }),
          });
          if (res.ok) {
            const data = (await res.json().catch(() => null)) as { text?: string | null } | null;
            pdfText = typeof data?.text === "string" && data.text.length >= 40 ? data.text : null;
          }
        }
      } catch (err) {
        log.warn("pdf_text_extract_failed", { attachmentId, err });
      }
      // No usable text layer is NOT terminal anymore — the raster→vision
      // fallback below reads the pixels instead (scanned PDFs and
      // broken-font print-to-PDFs both land there).
    }

    const parsed = await withAiBudget<ReceiptExtraction | null>(
      env,
      "receipt-extract",
      async () => {
        // workers-types lags the vision-model input shapes (same situation as
        // the reranker in lib/ai/embeddings.ts) — cast the run signature.
        const ai = env.AI as unknown as {
          run: (
            model: string,
            input: Record<string, unknown>,
            opts?: Record<string, unknown>,
          ) => Promise<{ response?: unknown }>;
        };
        // Route through AI Gateway for observability (cache disabled — every
        // receipt is unique, but the calls still show in the gateway
        // dashboard tagged feature=receipt-extract).
        const { aiRunGatewayOpts } = await import("@/lib/ai/gateway");
        const gw = aiRunGatewayOpts("receipt-extract", 0);

        // Summary rows returned AS items ("Items Subtotal", "Sales Tax",
        // "Tip", "Total", member credits) roughly double the items sum and
        // trip the arithmetic gate even when every real item is perfect —
        // the prompt forbids them, but a deterministic filter is cheaper
        // than a corrective retry (2026-07-15 Costco multi-page run:
        // header facts all correct, items stripped for exactly this).
        const tryParse = (raw: unknown): ReceiptExtraction | null => {
          const text = typeof raw === "string" ? raw : raw != null ? JSON.stringify(raw) : "";
          const first = extractFirstJsonObject(text);
          if (!first) return null;
          try {
            const candidate = extractionSchema.safeParse(JSON.parse(first));
            if (!candidate.success) return null;
            return {
              ...candidate.data,
              items: candidate.data.items.filter((i) => !SUMMARY_ROW.test(i.name)),
            };
          } catch {
            return null;
          }
        };

        // Both ladders share the same attempt semantics: a parse failure
        // retries as before, and a parse that FAILS the items-sum arithmetic
        // check retries WITH corrective feedback (the 2026-07-15 Instacart
        // size-line failure — the model multiplied "18 x 11.5 fl oz" into a
        // price). If every attempt fails arithmetic, the best parse is kept
        // but its ITEMS are stripped: merchant/date/total (and the verify
        // line) still land, garbage amounts never display.
        const correctiveNote = (sum: number, total: number) =>
          `\n\nIMPORTANT: your previous answer's item amounts were wrong (they summed to ${sum} cents against a ${total}-cent receipt total, or most items had no price). Each item's amountCents must be ITS OWN $-prefixed price. Never compute amounts from package sizes/quantities, never assign a subtotal to one item, and OMIT any item whose price you cannot find.`;

        // Box, not a bare let: assignments happen only inside runLadder, and TS's
        // CFA would otherwise narrow a bare variable to its initial null at the
        // read site below.
        const bestInsane: { v: ReceiptExtraction | null } = { v: null };

        // Hard wall-clock budget across EVERY attempt in this extraction —
        // without it, the worst case (text ladder + raster + vision ladder)
        // ran minutes: past the UI poll window and, for inline re-scans,
        // past Cloudflare's ~100s response deadline (the 2026-07-15
        // "spinner never resolves" report).
        const deadline = Date.now() + 90_000;

        const runLadder = async (
          models: readonly string[],
          inputFor: (feedback: string, model: string) => Record<string, unknown>,
          // Sub-budget for a ladder that has a fallback modality behind it
          // (the PDF text pass) — without it, four doomed text calls on a
          // price-less text layer ate the whole deadline and raster+vision
          // never ran (2026-07-15).
          until: number = deadline,
        ): Promise<ReceiptExtraction | null> => {
          for (const model of models) {
            let feedback = "";
            let modelErrored = false;
            for (let attempt = 0; attempt < 2; attempt++) {
              if (Date.now() > until) return null;
              try {
                const res = await ai.run(model, inputFor(feedback, model), gw);
                const candidate = tryParse(res?.response);
                if (!candidate) continue;
                if (itemsSumPlausible(candidate)) return candidate;
                bestInsane.v = candidate;
                const sum = candidate.items.reduce((s, i) => s + i.amountCents, 0);
                log.warn("receipt_items_sum_implausible", {
                  attachmentId, model, attempt, sum, total: candidate.totalCents,
                  items: candidate.items.map((i) => `${i.name.slice(0, 40)}=${i.amountCents}`).join("|").slice(0, 900),
                });
                feedback = candidate.totalCents ? correctiveNote(sum, candidate.totalCents) : "";
              } catch (err) {
                log.warn("receipt_model_attempt_failed", { attachmentId, model, attempt, err });
                modelErrored = true;
                break; // model-level error (unknown model / input shape) — next candidate
              }
            }
            // A weaker fallback model is only worth consulting when the
            // primary ERRORED (unavailable), not when it answered badly —
            // the 8B fallback demonstrably invents amounts the primary
            // already refused to invent.
            if (!modelErrored) return null;
          }
          return null;
        };

        // Llama 4 takes images ONLY via the multimodal `messages`
        // content-parts format and silently IGNORES a top-level `image`
        // field — it then hallucinates a receipt from the prompt alone
        // (the 2026-07-15 "Walmart $12.34" incident: the answer was the
        // prompt's own example values). The legacy `{prompt, image}`
        // shape is what the 3.2-vision fallback expects.
        const visionOn = (imageBytes: Uint8Array, mime: string) => {
          const prompt = buildPrompt(categoryNames);
          const dataUrl = `data:${mime};base64,${toBase64(imageBytes)}`;
          return runLadder(RECEIPT_VISION_MODELS, (feedback, model) =>
            model.includes("llama-4")
              ? {
                  messages: [
                    {
                      role: "user",
                      content: [
                        { type: "text", text: prompt + feedback },
                        { type: "image_url", image_url: { url: dataUrl } },
                      ],
                    },
                  ],
                  max_tokens: 1000,
                  temperature: 0,
                }
              : {
                  prompt: prompt + feedback,
                  image: Array.from(imageBytes),
                  max_tokens: 1000,
                  temperature: 0,
                },
          );
        };

        let result: ReceiptExtraction | null = null;
        if (isPdf) {
          // Pick ONE modality upfront (2026-07-15 cost pass): a text layer
          // with no priced item lines (broken-font print-to-PDFs, scans)
          // means the text ladder is DOOMED — it burned 2-4 model calls and
          // ~30s on every such scan before falling back. The line count is
          // deterministic, so route directly and spend zero wasted calls;
          // the raster render is likewise skipped entirely when the text
          // layer looks complete (the common digital-invoice case).
          const textUsable = pdfText != null && pricedItemLineCount(pdfText) >= 2;
          if (textUsable) {
            result = await runLadder(
              RECEIPT_TEXT_MODELS,
              (feedback) => ({
                prompt: `${buildPrompt(categoryNames)}\n\nThe receipt's extracted text (instead of a photo):\n${pdfText}${feedback}`,
                max_tokens: 1000,
                temperature: 0,
              }),
              // Reserve most of the deadline for raster+vision behind it.
              Math.min(deadline, Date.now() + 30_000),
            );
          }
          if (!result) {
            // Raster→vision: the primary path for price-less/scanned PDFs,
            // and the fallback when a usable-looking text read still never
            // passed arithmetic. Pixels always carry the prices.
            const raster = await rasterizePdfFirstPage(env, bytes, attachmentId).catch(() => null);
            if (raster) {
              bestInsane.v = null; // a fresh modality — don't inherit text-path garbage
              result = await visionOn(raster, "image/png");
            }
          }
        } else {
          result = await visionOn(bytes, args.contentType);
        }
        if (result) return result;
        // Arithmetic never checked out — keep the header facts, drop the items.
        if (bestInsane.v) return { ...bestInsane.v, items: [] };
        return null;
      },
      () => null,
      2, // budget-account the ladder honestly: up to ~2 real model calls typical
    );

    if (!parsed) return await setStatus("failed");
    if (!parsed.isReceipt) return await setStatus("unsupported", parsed);
    return await setStatus("done", parsed);
  } catch (err) {
    log.warn("receipt_extract_failed", { attachmentId, err });
    return await setStatus("failed");
  }
}

/**
 * Map a stored attachment row to its wire shape, deriving the suggestion
 * bundle when a done extraction exists. `txn` null (e.g. the upload route's
 * immediate 201, where extraction is still pending) skips suggestion math.
 */
export function buildAttachmentWire(
  meta: AttachmentMeta,
  txn: { amountCents: number; categoryId: string | null; hasSplits: boolean } | null,
  activeCategories: CategoryLite[],
): NonNullable<TransactionDetailResponse["attachments"]>[number] {
  const base = {
    id: meta.id,
    filename: meta.filename,
    contentType: meta.contentType,
    sizeBytes: meta.sizeBytes,
    createdAt: meta.createdAt,
  };
  if (!meta.extractionStatus) return base; // pre-0138 row — no extraction field
  // The column is free text at the D1 layer; anything unrecognized (never
  // expected) degrades to "failed" so the wire enum stays honest.
  const KNOWN: ExtractionStatus[] = ["pending", "done", "failed", "skipped_opt_out", "unsupported"];
  const status: ExtractionStatus = (KNOWN as string[]).includes(meta.extractionStatus)
    ? (meta.extractionStatus as ExtractionStatus)
    : "failed";

  const stored = status === "done" ? parseStoredExtraction(meta.extractionJson) : null;
  if (!stored || !txn) {
    return { ...base, extraction: { status } };
  }
  const s = computeReceiptSuggestions(stored, txn, activeCategories);
  return {
    ...base,
    extraction: {
      status,
      merchant: stored.merchant ?? null,
      date: stored.date ?? null,
      totalCents: stored.totalCents ?? null,
      items: s.items,
      totalMatch: s.totalMatch,
      suggestedCategory: s.suggestedCategory,
      suggestedSplit: s.suggestedSplit,
    },
  };
}

/**
 * Arithmetic plausibility of the ITEM amounts against the receipt total —
 * the guard that caught the 2026-07-15 Instacart failure, where the model
 * multiplied package-size lines ("18 x 11.5 fl oz" → $207.00) instead of
 * reading the $ prices and items summed to ~3.3× the charge. Items should
 * land between ~25% (huge tip/fees edge) and ~135% (small discount edge)
 * of the total; outside that, the item read is garbage. No total or no
 * items → nothing to check, treat as plausible.
 */
export function itemsSumPlausible(extraction: ReceiptExtraction): boolean {
  const all = extraction.items;
  const priced = all.filter((i) => i.amountCents > 0);
  // Zero-heavy multi-item lists are a pairing failure, not a real read —
  // the 2026-07-15 follow-up: prices missing from the text layer, model
  // dumped the subtotal on item 1 and zeroed six others (which PASSED the
  // old sum check at 95% of total).
  if (all.length >= 3 && priced.length * 2 < all.length) return false;
  // Same failure shape: one item carrying essentially everything.
  if (priced.length >= 3) {
    const sum = priced.reduce((s, i) => s + i.amountCents, 0);
    const max = Math.max(...priced.map((i) => i.amountCents));
    if (max > sum * 0.9) return false;
  }
  const total = extraction.totalCents;
  if (!total || total <= 0 || priced.length === 0) return true;
  const sum = priced.reduce((s, i) => s + i.amountCents, 0);
  return sum >= total * 0.25 && sum <= total * 1.35;
}

/**
 * Dispatch an extraction to the CONSUMER worker (2026-07-15d). The main
 * worker's OpenNext route handlers cannot reliably keep post-response work
 * alive (`waitUntil` extractions never ran — zero gateway calls), so the
 * ladder executes on the consumer, a plain Worker whose ctx.waitUntil is
 * dependable. This call only ACKs the handoff (~100ms) — await it inline.
 * Dispatch failure marks the row `failed` (re-scannable), never `pending`.
 */
export async function dispatchReceiptExtraction(
  env: CompoundEnv,
  args: {
    attachmentId: string;
    r2Key: string;
    contentType: string;
    uploaderId: string;
    txnOwnerId: string;
    categories: CategoryLite[];
    table?: "transaction_attachments" | "receipt_inbox";
  },
): Promise<void> {
  const consumerUrl = (env as unknown as { CONSUMER_WORKER_URL?: string }).CONSUMER_WORKER_URL;
  const secret = (env as unknown as { JOBS_TRIGGER_SECRET?: string }).JOBS_TRIGGER_SECRET;
  const table = args.table ?? "transaction_attachments";
  const markFailed = () =>
    env.DB_CORE
      .prepare(`UPDATE ${table} SET extraction_status = 'failed' WHERE id = ?`)
      .bind(args.attachmentId)
      .run()
      .catch(() => {});
  if (!consumerUrl || !secret) {
    log.warn("receipt_dispatch_unconfigured", { attachmentId: args.attachmentId });
    await markFailed();
    return;
  }
  try {
    const res = await fetch(`${consumerUrl}/__run-receipt-extract`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-jobs-secret": secret },
      body: JSON.stringify(args),
    });
    if (!res.ok) {
      log.warn("receipt_dispatch_failed", { attachmentId: args.attachmentId, status: res.status });
      await markFailed();
    }
  } catch (err) {
    log.warn("receipt_dispatch_failed", { attachmentId: args.attachmentId, err });
    await markFailed();
  }
}

/** Parse a stored extraction_json column value. Null-safe. */
export function parseStoredExtraction(json: string | null | undefined): ReceiptExtraction | null {
  if (!json) return null;
  try {
    const parsed = extractionSchema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * User correction of one item's category tag (2026-07-16) — pure. Writes the
 * category NAME (the same representation the model emits) into the stored
 * extraction so read-time resolution keeps one code path; null clears the
 * tag. `index` addresses the STORED items array (the wire `items[].index`
 * field). Out-of-range → null (the route 400s). A later re-scan overwrites
 * the whole extraction, corrections included — re-scan is explicit, so
 * that's the expected "start over".
 */
export function setStoredItemCategory(
  extraction: ReceiptExtraction,
  index: number,
  categoryName: string | null,
): ReceiptExtraction | null {
  if (!Number.isInteger(index) || index < 0 || index >= extraction.items.length) return null;
  return {
    ...extraction,
    items: extraction.items.map((it, i) => (i === index ? { ...it, category: categoryName } : it)),
  };
}

/** Total-verify tolerance: a receipt "matches" within max($1, 2%). */
function totalMatches(extractedCents: number, txnAbsCents: number): boolean {
  return Math.abs(extractedCents - txnAbsCents) <= Math.max(100, Math.round(txnAbsCents * 0.02));
}

/**
 * Pure, deterministic suggestion math (unit-tested — no model involved).
 *
 * Split suggestion invariants:
 *   • only for an unsplit EXPENSE with ≥2 category groups of item value
 *   • item total must be within 30% of the charge (else the receipt likely
 *     doesn't correspond to this transaction — no suggestion)
 *   • rows are the item groups scaled pro-rata onto the FULL charge
 *     (distributing tax/tip/rounding), fixed-up so they sum EXACTLY to
 *     |amount| with every row ≥ 1¢ — the shape splitTransaction demands
 */
export function computeReceiptSuggestions(
  extraction: ReceiptExtraction,
  txn: { amountCents: number; categoryId: string | null; hasSplits: boolean },
  categories: CategoryLite[],
): ReceiptSuggestions {
  const byName = new Map(categories.map((c) => [c.name.toLowerCase(), c]));
  // Zero/negative-amount items are pairing noise (an item the model saw but
  // couldn't price) — never display them. `index` is the STORED position
  // (pre-filter) so a client edit round-trips to the right item.
  const items = extraction.items
    .map((it, index) => ({ it, index }))
    .filter(({ it }) => it.amountCents > 0)
    .map(({ it, index }) => {
      const cat = it.category ? byName.get(it.category.toLowerCase()) ?? null : null;
      return {
        index,
        name: it.name,
        amountCents: it.amountCents,
        categoryId: cat?.id ?? null,
        categoryName: cat?.name ?? null,
      };
    });

  const txnAbs = Math.abs(txn.amountCents);
  const match =
    extraction.totalCents != null && txnAbs > 0 ? totalMatches(extraction.totalCents, txnAbs) : null;

  // Group item value by resolved category (null = unmatched bucket).
  const groups = new Map<string | null, number>();
  for (const it of items) {
    if (it.amountCents <= 0) continue;
    groups.set(it.categoryId, (groups.get(it.categoryId) ?? 0) + it.amountCents);
  }
  const itemsSum = [...groups.values()].reduce((s, v) => s + v, 0);

  // Category suggestion: one real category holds ≥80% of the item value and
  // the transaction isn't already there (or is uncategorized). Split rows
  // carry their own categories, so a split txn gets no suggestion.
  let suggestedCategory: ReceiptSuggestions["suggestedCategory"] = null;
  if (!txn.hasSplits && itemsSum > 0) {
    for (const [catId, value] of groups) {
      if (catId && value / itemsSum >= 0.8 && catId !== txn.categoryId) {
        const c = categories.find((x) => x.id === catId);
        if (c) suggestedCategory = { id: c.id, name: c.name };
        break;
      }
    }
  }

  // Split suggestion.
  let suggestedSplit: ReceiptSuggestions["suggestedSplit"] = null;
  const realGroups = [...groups.entries()].filter(([, v]) => v > 0);
  if (
    !txn.hasSplits &&
    txn.amountCents > 0 && // expense only
    realGroups.length >= 2 &&
    itemsSum > 0 &&
    Math.abs(itemsSum - txnAbs) <= txnAbs * 0.3
  ) {
    // Scale each group onto the full charge, then pin exact-sum by handing
    // the drift to the largest row (same penny logic as makeSplitRows).
    const scaled = realGroups.map(([catId, value]) => ({
      categoryId: catId,
      amountCents: Math.round((value / itemsSum) * txnAbs),
    }));
    const drift = txnAbs - scaled.reduce((s, r) => s + r.amountCents, 0);
    if (drift !== 0) {
      const largest = scaled.reduce((a, b) => (b.amountCents > a.amountCents ? b : a));
      largest.amountCents += drift;
    }
    if (scaled.every((r) => r.amountCents >= 1)) {
      suggestedSplit = scaled.map((r) => {
        const c = r.categoryId ? categories.find((x) => x.id === r.categoryId) ?? null : null;
        return { categoryId: r.categoryId, categoryName: c?.name ?? null, amountCents: r.amountCents };
      });
    }
  }

  return { items, totalMatch: match, suggestedCategory, suggestedSplit };
}
