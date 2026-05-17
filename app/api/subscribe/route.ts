import { NextRequest, NextResponse } from "next/server";
import { validateBody } from "@/lib/validate";
import { subscribeRequestSchema } from "@/schemas/api";

export async function POST(request: NextRequest) {
  const parsed = await validateBody(request, subscribeRequestSchema);
  if (!parsed.ok) return parsed.response;

  const { email, firstName } = parsed.data;

  const apiKey = process.env.CONVERTKIT_API_KEY;
  const formId = process.env.NEXT_PUBLIC_CONVERTKIT_FORM_ID;

  if (!apiKey || !formId) {
    console.error("[subscribe] ConvertKit env vars not configured");
    return NextResponse.json({ error: "Service temporarily unavailable" }, { status: 503 });
  }

  const ckRes = await fetch(
    `https://api.convertkit.com/v3/forms/${formId}/subscribe`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key:    apiKey,
        email,
        first_name: firstName ?? "",
      }),
    }
  );

  if (!ckRes.ok) {
    // Log only the status code — not the response body which may contain
    // API-internal details or reflect user input back.
    console.error(`[subscribe] ConvertKit responded ${ckRes.status}`);
    return NextResponse.json({ error: "Subscription failed, please try again" }, { status: 502 });
  }

  return NextResponse.json({ success: true });
}
