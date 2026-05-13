import { NextRequest, NextResponse } from "next/server";

export async function POST(request: NextRequest) {
  let email: string | undefined;
  let firstName: string | undefined;

  try {
    const body = await request.json();
    email = body.email;
    firstName = body.firstName;
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ error: "Valid email is required" }, { status: 400 });
  }

  const apiKey = process.env.CONVERTKIT_API_KEY;
  const formId = process.env.NEXT_PUBLIC_CONVERTKIT_FORM_ID;

  if (!apiKey || !formId) {
    console.error("ConvertKit env vars missing: CONVERTKIT_API_KEY or NEXT_PUBLIC_CONVERTKIT_FORM_ID");
    return NextResponse.json({ error: "Service temporarily unavailable" }, { status: 503 });
  }

  const ckRes = await fetch(
    `https://api.convertkit.com/v3/forms/${formId}/subscribe`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: apiKey,
        email,
        first_name: firstName ?? "",
      }),
    }
  );

  if (!ckRes.ok) {
    const text = await ckRes.text().catch(() => "");
    console.error(`ConvertKit error ${ckRes.status}: ${text}`);
    return NextResponse.json({ error: "Subscription failed, please try again" }, { status: 502 });
  }

  return NextResponse.json({ success: true });
}
