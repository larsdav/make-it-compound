import { createClient } from "@/lib/supabase/server";
import { decryptAccountMask } from "@/lib/encryption";
import { detectReadRateBurst } from "@/lib/anomaly";
import { NextRequest, NextResponse } from "next/server";
import { validateQuery } from "@/lib/validate";
import { transactionExportQuerySchema } from "@/schemas/api";

export async function GET(req: NextRequest) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = validateQuery(req.nextUrl.searchParams, transactionExportQuerySchema);
  if (!parsed.ok) return parsed.response;
  const { month } = parsed.data;

  const [year, mon] = month.split("-").map(Number) as [number, number];
  const monthStart = `${year}-${String(mon).padStart(2, "0")}-01`;
  const monthEnd = new Date(year, mon, 0).toISOString().split("T")[0]!;

  const { data: txns, error } = await supabase
    .from("transactions")
    .select("date, name, merchant_name, amount_cents, pending, notes, categories(name), accounts(name, mask)")
    .eq("user_id", user.id)
    .gte("date", monthStart)
    .lte("date", monthEnd)
    .order("date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(5000);

  if (error) return NextResponse.json({ error: "Could not load transactions." }, { status: 500 });

  const rowCount = txns?.length ?? 0;
  void detectReadRateBurst({
    userId: user.id,
    rowCount,
    resource: "transaction",
    ip: req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim(),
    userAgent: req.headers.get("user-agent"),
  });

  try {
    const rows = [
      ["Date", "Merchant", "Amount", "Category", "Account", "Pending", "Notes"],
      ...(txns ?? []).map(t => {
        const cat = Array.isArray(t.categories) ? t.categories[0] : t.categories;
        const acct = Array.isArray(t.accounts) ? t.accounts[0] : t.accounts;
        const amount = (t.amount_cents / 100).toFixed(2);
        return [
          t.date,
          t.merchant_name ?? t.name,
          t.amount_cents < 0 ? amount : `-${amount}`,
          (cat as { name?: string } | null | undefined)?.name ?? "",
          acct ? `${(acct as { name?: string; mask?: string | null }).name}${(acct as { name?: string; mask?: string | null }).mask ? ` ····${decryptAccountMask((acct as { name?: string; mask?: string | null }).mask!)}` : ""}` : "",
          t.pending ? "Yes" : "No",
          t.notes ?? "",
        ];
      }),
    ];

    const csv = rows.map(r => r.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(",")).join("\n");

    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv",
        "Content-Disposition": `attachment; filename="transactions-${month}.csv"`,
      },
    });
  } catch {
    return NextResponse.json({ error: "Failed to generate CSV export." }, { status: 500 });
  }
}
