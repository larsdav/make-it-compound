/**
 * Guards the committed `.env.build.{prod,dev}` files against dropping a
 * build-time-required NEXT_PUBLIC_* value.
 *
 * Why: `scripts/swap-build-env.mjs` copies these files to
 * `.env.production.local` before `next build`, and NEXT_PUBLIC_* values are
 * STATICALLY INLINED into the bundle at build time — wrangler.jsonc runtime
 * vars cannot override them. A var that exists only in wrangler.jsonc
 * compiles to the literal `undefined`. That's how /blog rendered permanently
 * empty (2026-07-10 incident): getPosts() in app/(main)/blog/page.tsx guards
 * on NEXT_PUBLIC_SANITY_PROJECT_ID, which was never in the build env, so the
 * ISR-prerendered page baked in zero posts on every deploy.
 *
 * If you add a NEXT_PUBLIC_* var that any page reads at build/render time,
 * add it to wrangler.jsonc AND the .env.build files AND this list.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..");

function parseEnvFile(name: string): Record<string, string> {
  const raw = readFileSync(join(ROOT, name), "utf8");
  const out: Record<string, string> = {};
  for (const line of raw.split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && m[1] !== undefined && m[2] !== undefined) out[m[1]] = m[2];
  }
  return out;
}

const REQUIRED_IN_BOTH = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "NEXT_PUBLIC_SITE_URL",
  "PADDLE_CLIENT_TOKEN",
  "NEXT_PUBLIC_SANITY_PROJECT_ID",
  "NEXT_PUBLIC_SANITY_DATASET",
  // HubSpot chat widget — read at prerender time by the four marketing
  // mount pages via components/marketing/HubSpotChat.
  "NEXT_PUBLIC_HUBSPOT_PORTAL_ID",
  // Sentry `environment` tag (lib/sentry-config.ts) — with only the
  // wrangler.jsonc runtime var, the `?? "production"` fallback inlined into
  // both bundles and dev events arrived in Sentry tagged "production".
  "NEXT_PUBLIC_ENVIRONMENT",
] as const;

// Turnstile is deliberately prod-only (dev builds disable the widget —
// see the comment in .env.build.prod).
const REQUIRED_IN_PROD_ONLY = ["NEXT_PUBLIC_TURNSTILE_SITE_KEY"] as const;

describe.each(["prod", "dev"] as const)(".env.build.%s", (target) => {
  const env = parseEnvFile(`.env.build.${target}`);

  it.each([...REQUIRED_IN_BOTH])("defines %s with a non-empty value", (key) => {
    expect(env[key]).toBeDefined();
    expect(env[key]).not.toBe("");
  });

  it("has a real Sanity project id (not the CI placeholder)", () => {
    // The blog/thank-you data guards treat "placeholder" the same as unset.
    expect(env.NEXT_PUBLIC_SANITY_PROJECT_ID).not.toBe("placeholder");
  });
});

describe(".env.build.prod", () => {
  const env = parseEnvFile(".env.build.prod");

  it.each([...REQUIRED_IN_PROD_ONLY])("defines %s with a non-empty value", (key) => {
    expect(env[key]).toBeDefined();
    expect(env[key]).not.toBe("");
  });

  it("points NEXT_PUBLIC_SITE_URL at production", () => {
    expect(env.NEXT_PUBLIC_SITE_URL).toBe("https://makeitcompound.com");
  });

  it("tags Sentry events as production", () => {
    expect(env.NEXT_PUBLIC_ENVIRONMENT).toBe("production");
  });
});

describe(".env.build.dev", () => {
  const env = parseEnvFile(".env.build.dev");

  it("tags Sentry events as development", () => {
    expect(env.NEXT_PUBLIC_ENVIRONMENT).toBe("development");
  });
});

describe("build env matches wrangler.jsonc Sanity vars", () => {
  // Strip // and /* */ comments well enough to JSON.parse wrangler.jsonc.
  const raw = readFileSync(join(ROOT, "wrangler.jsonc"), "utf8");

  it("wrangler and .env.build agree on the Sanity project id", () => {
    const wranglerIds = [...raw.matchAll(/"NEXT_PUBLIC_SANITY_PROJECT_ID":\s*"([^"]+)"/g)].map(
      (m) => m[1],
    );
    expect(wranglerIds.length).toBeGreaterThan(0);
    const buildId = parseEnvFile(".env.build.prod").NEXT_PUBLIC_SANITY_PROJECT_ID;
    for (const id of wranglerIds) expect(id).toBe(buildId);
  });

  it("wrangler and .env.build agree on the HubSpot portal id", () => {
    const wranglerIds = [...raw.matchAll(/"NEXT_PUBLIC_HUBSPOT_PORTAL_ID":\s*"([^"]+)"/g)].map(
      (m) => m[1],
    );
    expect(wranglerIds.length).toBeGreaterThan(0);
    const buildId = parseEnvFile(".env.build.prod").NEXT_PUBLIC_HUBSPOT_PORTAL_ID;
    for (const id of wranglerIds) expect(id).toBe(buildId);
  });
});
