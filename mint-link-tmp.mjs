// Mint a magic-link token_hash for the dev demo coach (dev Supabase project,
// creds from .env.local). Prints ONLY the localhost confirm URL.
import { config } from "dotenv";
import { createClient } from "@supabase/supabase-js";

config({ path: "c:/make-it-compound/.env.local" });

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
const email = process.env.DEMO_COACH_EMAIL ?? "demo.coach@makeitcompound.com";
if (!url || !key) { console.error("missing env"); process.exit(1); }

const admin = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
if (error) { console.error("generateLink failed:", error.message); process.exit(1); }
const hash = data.properties?.hashed_token;
if (!hash) { console.error("no hashed_token"); process.exit(1); }
console.log(`http://localhost:3000/auth/confirm?token_hash=${hash}&type=magiclink&next=${encodeURIComponent("/coach/settings?tab=billing")}`);
