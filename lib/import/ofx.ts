/**
 * OFX / QFX transaction parser for the import dialog.
 *
 * Handles both OFX 1.x (SGML — unclosed leaf tags) and OFX 2.x (XML), which
 * also covers QFX (OFX plus Intuit-specific tags we ignore). Pure string
 * parsing, no DOM — runs client-side in the import dialog and in jest.
 *
 * Sign convention is the OFX one: TRNAMT > 0 is a credit (income),
 * TRNAMT < 0 is a debit (expense) — the opposite of the CSV import's
 * "negative = income" heuristic, so the caller must NOT re-apply that.
 */

export type OfxRow = {
  /** YYYY-MM-DD */
  date: string;
  name: string;
  /** Absolute amount, "0.00" format. */
  amount: string;
  is_income: boolean;
};

/** True when the file looks like OFX/QFX rather than CSV. */
export function looksLikeOfx(text: string): boolean {
  const head = text.slice(0, 512).toUpperCase();
  return head.includes("OFXHEADER") || head.includes("<OFX>") || head.includes("<OFX ");
}

/** Extract the value of a leaf tag inside one STMTTRN block. */
function tagValue(block: string, tag: string): string | null {
  // SGML leaf values run until the next '<' or end-of-line; XML values are
  // terminated by the closing tag, which the same pattern also stops at.
  const m = block.match(new RegExp(`<${tag}>([^<\\r\\n]*)`, "i"));
  const v = m?.[1]?.trim();
  return v ? decodeEntities(v) : null;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** DTPOSTED like "20240115" / "20240115120000[0:GMT]" → "2024-01-15". */
function parseOfxDate(raw: string): string | null {
  const m = raw.match(/^(\d{4})(\d{2})(\d{2})/);
  if (!m) return null;
  const [, y, mo, d] = m;
  const month = Number(mo), day = Number(d);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${y}-${mo}-${d}`;
}

/** TRNAMT like "-42.50", "+1,234.56", "-1234,56" → signed number. */
function parseOfxAmount(raw: string): number | null {
  let s = raw.replace(/\s/g, "");
  if (s.includes(",") && s.includes(".")) s = s.replace(/,/g, "");
  else if (s.includes(",")) s = s.replace(",", ".");
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

/**
 * Parse an OFX/QFX document into import rows. Rows with an unparseable date
 * or amount, a zero amount, or no usable description are skipped; duplicate
 * FITIDs within the file are dropped (first occurrence wins).
 */
export function parseOfx(text: string): OfxRow[] {
  const rows: OfxRow[] = [];
  const seenFitIds = new Set<string>();

  const blocks = text.match(/<STMTTRN>[\s\S]*?<\/STMTTRN>/gi) ?? [];
  for (const block of blocks) {
    const fitId = tagValue(block, "FITID");
    if (fitId) {
      if (seenFitIds.has(fitId)) continue;
      seenFitIds.add(fitId);
    }

    const rawDate = tagValue(block, "DTPOSTED");
    const rawAmount = tagValue(block, "TRNAMT");
    if (!rawDate || !rawAmount) continue;

    const date = parseOfxDate(rawDate);
    const signed = parseOfxAmount(rawAmount);
    if (!date || signed == null || signed === 0) continue;

    const name = tagValue(block, "NAME") ?? tagValue(block, "MEMO");
    if (!name) continue;

    rows.push({
      date,
      name: name.slice(0, 200),
      amount: Math.abs(signed).toFixed(2),
      is_income: signed > 0,
    });
  }
  return rows;
}
