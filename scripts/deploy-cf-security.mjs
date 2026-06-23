/**
 * deploy-cf-security.mjs
 *
 * Deploys WAF custom rules, rate limiting rules, and security zone settings
 * for makeitcompound.com.
 *
 * Requirements:
 *   - CF API token with the following permissions on makeitcompound.com:
 *       Zone > WAF                – Edit
 *       Zone > Firewall Services  – Edit
 *       Zone > Zone Settings      – Edit
 *       Zone > Rate Limiting      – Edit  (Pro plan only)
 *   - Pro plan or higher for rate limiting rules (free plan = custom WAF only)
 *
 * Create the token at: https://dash.cloudflare.com/profile/api-tokens
 * Use the "Edit zone DNS" template as a base, then add the permissions above.
 *
 * Usage:
 *   CLOUDFLARE_API_TOKEN=<token> node scripts/deploy-cf-security.mjs
 *
 * Safe to re-run — the script deletes and recreates each ruleset rather
 * than diffing, so the result is always exactly what's defined here.
 *
 * On the free plan, only the WAF_RULES block runs. Rate limiting is skipped
 * automatically when the plan check detects free.
 */

const ZONE_ID    = "e16a37e1a578642d2fcb9ff76ba07738";
const TOKEN      = process.env.CLOUDFLARE_API_TOKEN;

if (!TOKEN) {
  console.error("ERROR: set CLOUDFLARE_API_TOKEN env var");
  process.exit(1);
}

const cf = (path, opts = {}) =>
  fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...opts,
    headers: {
      "Authorization": `Bearer ${TOKEN}`,
      "Content-Type":  "application/json",
      ...(opts.headers ?? {}),
    },
  }).then(async (r) => {
    const j = await r.json();
    if (!j.success) throw new Error(`CF API error on ${path}: ${JSON.stringify(j.errors)}`);
    return j;
  });

// ─── 1. Zone security settings ───────────────────────────────────────────────
// These work on the free plan.

const ZONE_SETTINGS = [
  // Redirect all HTTP to HTTPS
  { id: "always_use_https",        value: "on"  },
  // Minimum TLS version
  { id: "min_tls_version",         value: "1.2" },
  // TLS 1.3
  { id: "tls_1_3",                 value: "zrt" }, // "zrt" = on + 0-RTT
  // Security level — "medium" challenges known threats, doesn't block legit traffic
  { id: "security_level",          value: "medium" },
  // Browser Integrity Check — detects headless browsers and spoofed UAs
  { id: "browser_check",           value: "on"  },
  // Hotlinking protection (images, PDFs)
  { id: "hotlink_protection",      value: "on"  },
  // Email address obfuscation in HTML
  { id: "email_obfuscation",       value: "on"  },
  // Server-side excludes — hides content from bad actors
  { id: "server_side_exclude",     value: "on"  },
];

// ─── 2. WAF Custom Rules (http_request_firewall_custom phase) ─────────────────
// Free plan: up to 5 rules. Pro+: up to 100.
// Priority = lower number runs first.

const WAF_RULES = [
  {
    // Free plan doesn't support the `matches` (regex) operator — use eq/len approach.
    // Catches curl default, empty string, and the most common headless scraper UAs.
    description: "Block empty or headless User-Agent",
    expression:  [
      `http.user_agent eq ""`,
      `http.user_agent eq "Go-http-client/1.1"`,
      `http.user_agent eq "Go-http-client/2.0"`,
      `http.user_agent eq "python-requests"`,
      `http.user_agent eq "Python-urllib/3"`,
      `http.user_agent eq "libwww-perl"`,
    ].join(" or "),
    action:   "block",
    priority: 1,
  },
  {
    description: "Block known vulnerability scanners",
    expression:  [
      `http.user_agent contains "sqlmap"`,
      `http.user_agent contains "nikto"`,
      `http.user_agent contains "nmap"`,
      `http.user_agent contains "masscan"`,
      `http.user_agent contains "zgrab"`,
      `http.user_agent contains "nuclei"`,
      `http.user_agent contains "dirbuster"`,
      `http.user_agent contains "gobuster"`,
      `http.user_agent contains "hydra"`,
      `http.user_agent contains "burpsuite"`,
    ].join(" or "),
    action:   "block",
    priority: 2,
  },
  {
    description: "Block path traversal attempts",
    expression: [
      `http.request.uri.path contains "../"`,
      `http.request.uri.path contains "..%2F"`,
      `http.request.uri.path contains "%2e%2e"`,
      `http.request.uri.path contains "..%5C"`,
    ].join(" or "),
    action:   "block",
    priority: 3,
  },
  {
    description: "Block WordPress/PHP scanner probing (we don't run WordPress)",
    expression: [
      `http.request.uri.path contains "wp-login"`,
      `http.request.uri.path contains "wp-admin"`,
      `http.request.uri.path contains "xmlrpc.php"`,
      `http.request.uri.path contains ".php"`,
      `http.request.uri.path contains "/cgi-bin/"`,
      `http.request.uri.path contains "/.git/"`,
      `http.request.uri.path contains "/.env"`,
      `http.request.uri.path contains "/etc/passwd"`,
    ].join(" or "),
    action:   "block",
    priority: 4,
  },
  {
    // Financial app — challenge high-risk IPs trying to access /app/* or /api/*
    // cf.threat_score > 14 = medium-high risk per Cloudflare's threat intel
    description: "Challenge high-threat-score IPs on app/API routes",
    expression:  `(cf.threat_score gt 14) and (starts_with(http.request.uri.path, "/app") or starts_with(http.request.uri.path, "/api") or starts_with(http.request.uri.path, "/coach") or starts_with(http.request.uri.path, "/admin"))`,
    action:      "managed_challenge",
    priority:    5,
  },
];

// ─── 3. Rate Limiting Rules (http_ratelimit phase) ───────────────────────────
// Requires Pro plan. Script skips this block automatically on free.
// Uses the Cloudflare Rulesets API (new-style rate limiting).

// Free plan: 1 rate-limit rule slot. Pro+: up to 100.
// On free we combine all sensitive endpoints into one rule. Pro gets the
// fine-grained breakdown below — uncomment the additional rules when you
// upgrade and they'll deploy automatically.
const RATE_LIMIT_RULES = [
  {
    // Note: /signup is intentionally NOT in this rule — it's a GET that
    // just renders the page, and the downstream magic-link endpoint
    // (/api/auth/*) is already covered. Turnstile guards the form itself.
    description: "Sensitive endpoints — auth + coach connect + coach apply + newsletter subscribe",
    expression: [
      `starts_with(http.request.uri.path, "/auth/")`,
      `starts_with(http.request.uri.path, "/api/auth/")`,
      `http.request.uri.path eq "/api/coach/connect"`,
      `http.request.uri.path eq "/coaches/apply"`,
      // Public newsletter capture (re-enabled 2026-06-23) — Turnstile + KV
      // per-IP/per-email limits also guard it in the route, this is the
      // belt-and-suspenders edge rule.
      `http.request.uri.path eq "/api/subscribe"`,
    ].join(" or "),
    ratelimit: {
      characteristics:      ["ip.src"],
      period:               300,   // 5 minutes
      requests_per_period:  10,
      mitigation_timeout:   600,   // 10-minute block
    },
    action: "block",
  },
  {
    // Protects the paid Plaid balance-refresh call ($0.12/call) at the edge,
    // mirroring the in-app IP gate in app/api/plaid/refresh-balance/route.ts
    // (5 req / 60s / IP). VERIFY these numbers match the rule you set in the
    // dashboard — running this script delete/recreates the ruleset and will
    // OVERWRITE the live values with whatever is here.
    description: "Plaid refresh-balance — paid call protection",
    expression: `http.request.uri.path eq "/api/plaid/refresh-balance"`,
    ratelimit: {
      characteristics:      ["ip.src"],
      period:               60,
      requests_per_period:  5,
      mitigation_timeout:   60,
    },
    action: "block",
  },
  // ── Wants a 3rd rule slot — current plan allows only 2 rate-limit rules ────
  // General /api/* anti-scraping backstop. NOT deployable until the plan allows
  // a 3rd rule (Business+) — CF rejects the extra rule otherwise. Until then,
  // the per-endpoint in-app limiters (incl. KV-backed /api/ask + /api/insights)
  // cover API scraping/cost abuse. To enable: bump the plan, then uncomment.
  // {
  //   description: "General API rate limit — anti-scraping backstop",
  //   expression: `(starts_with(http.request.uri.path, "/api/") and not starts_with(http.request.uri.path, "/api/webhooks/") and http.request.uri.path ne "/api/plaid/webhook" and http.request.uri.path ne "/api/health")`,
  //   ratelimit: { characteristics: ["ip.src"], period: 60, requests_per_period: 600, mitigation_timeout: 60 },
  //   action: "block",
  // },
];

// ─── Helpers ─────────────────────────────────────────────────────────────────

async function getPlanName() {
  const { result } = await cf(`/zones/${ZONE_ID}`);
  return result.plan?.legacy_id ?? "free";
}

async function applyZoneSettings() {
  console.log("\n── Zone security settings ──────────────────────────────────────");
  for (const setting of ZONE_SETTINGS) {
    try {
      await cf(`/zones/${ZONE_ID}/settings/${setting.id}`, {
        method: "PATCH",
        body: JSON.stringify({ value: setting.value }),
      });
      console.log(`  ✓  ${setting.id} = ${setting.value}`);
    } catch (e) {
      // Some settings require paid plan or specific features — log and continue
      console.warn(`  ⚠  ${setting.id}: ${e.message}`);
    }
  }
}

async function getOrCreateRuleset(phase, name) {
  const { result: list } = await cf(`/zones/${ZONE_ID}/rulesets`);
  const existing = list.find((r) => r.phase === phase);
  if (existing) return existing.id;
  const { result } = await cf(`/zones/${ZONE_ID}/rulesets`, {
    method: "POST",
    body: JSON.stringify({ name, kind: "zone", phase }),
  });
  return result.id;
}

async function replaceRulesetRules(rulesetId, rules) {
  await cf(`/zones/${ZONE_ID}/rulesets/${rulesetId}`, {
    method: "PUT",
    body: JSON.stringify({ rules }),
  });
}

async function applyWafRules() {
  console.log("\n── WAF custom rules ────────────────────────────────────────────");
  const id = await getOrCreateRuleset(
    "http_request_firewall_custom",
    "MIC — WAF custom rules",
  );
  await replaceRulesetRules(
    id,
    WAF_RULES.map((r) => ({
      description: r.description,
      expression:  r.expression,
      action:      r.action,
      enabled:     true,
    })),
  );
  console.log(`  ✓  ${WAF_RULES.length} rules deployed (ruleset ${id})`);
  WAF_RULES.forEach((r) => console.log(`     • ${r.description}`));
}

async function applyRateLimiting() {
  console.log("\n── Rate limiting rules ─────────────────────────────────────────");
  const id = await getOrCreateRuleset(
    "http_ratelimit",
    "MIC — rate limiting",
  );
  await replaceRulesetRules(
    id,
    RATE_LIMIT_RULES.map((r) => ({
      description: r.description,
      expression:  r.expression,
      action:      r.action,
      ratelimit:   r.ratelimit,
      enabled:     true,
    })),
  );
  console.log(`  ✓  ${RATE_LIMIT_RULES.length} rules deployed (ruleset ${id})`);
  RATE_LIMIT_RULES.forEach((r) => console.log(`     • ${r.description}`));
}

// ─── Main ─────────────────────────────────────────────────────────────────────

(async () => {
  console.log(`Deploying Cloudflare security rules to makeitcompound.com (zone ${ZONE_ID})\n`);

  const plan = await getPlanName();
  console.log(`Zone plan: ${plan}`);

  await applyZoneSettings();
  await applyWafRules();

  if (plan === "free") {
    console.log("\n── Rate limiting ───────────────────────────────────────────────");
    console.log("  ⚠  Skipped — rate limiting requires Pro plan ($25/mo).");
    console.log("     Upgrade at: https://dash.cloudflare.com/64aa1ee0afc40580ee580b68139fd0ed/makeitcompound.com/plan");
    console.log("     Then re-run this script to deploy rate limiting rules.");
  } else {
    await applyRateLimiting();
  }

  console.log("\n✓ Done. Verify rules in the dashboard:");
  console.log("  https://dash.cloudflare.com/64aa1ee0afc40580ee580b68139fd0ed/makeitcompound.com/security/waf");
})().catch((e) => {
  console.error("\nFATAL:", e.message);
  process.exit(1);
});
