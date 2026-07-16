/**
 * Layout-aware PDF text extraction (2026-07-15) — CONSUMER-ONLY module.
 *
 * The pdf.js build (`unpdf`) is too heavy for the MAIN worker (bundling it
 * blew the 10 MiB script limit and silently failed two deploys), so this
 * lives on the consumer and is reached two ways: the /__extract-pdf-text
 * internal endpoint (cross-worker HTTP, x-jobs-secret) and direct import by
 * the receipt_extract fanout handler (a Worker cannot fetch its own
 * hostname, so in-process work must call the function, not the endpoint).
 *
 * Naive `extractText` loses column association entirely — item names and
 * their prices end up paragraphs apart and the model pairs them wrong (the
 * 2026-07-15 Costco run put the subtotal on item 1). Instead, cluster text
 * items into visual LINES by their y coordinate (÷3 rounding absorbs
 * baseline jitter), sort each line's cells by x, and join — the price
 * column lands on the same line as its item name, like a human reads it.
 */

export async function extractPdfTextLines(bytes: Uint8Array): Promise<string | null> {
  const { getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(bytes);
  const lines: string[] = [];
  const maxPages = Math.min(pdf.numPages, 4);
  for (let p = 1; p <= maxPages; p++) {
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    const rows = new Map<number, { x: number; s: string }[]>();
    for (const item of tc.items as { str?: string; transform?: number[] }[]) {
      const s = item.str?.trim();
      if (!s || !item.transform) continue;
      const key = Math.round((item.transform[5] ?? 0) / 3);
      const cell = { x: item.transform[4] ?? 0, s };
      const row = rows.get(key);
      if (row) row.push(cell);
      else rows.set(key, [cell]);
    }
    for (const [, cells] of [...rows.entries()].sort((a, b) => b[0] - a[0])) {
      lines.push(cells.sort((a, b) => a.x - b.x).map((c) => c.s).join(" "));
    }
  }
  const merged = lines.join("\n").trim();
  return merged.length >= 40 ? merged.slice(0, 8000) : null;
}
