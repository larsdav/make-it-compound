# Health Check: Setup & Operations

`GET /api/health` is a gated uptime probe. It returns 404 to any caller
without the correct `x-health-token` header, returns 200 with a minimal
JSON body on success, and 503 if Supabase is unreachable. No internal
details (env var names, versions, error messages, stack traces) are ever
returned in the body.

For implementation, see [app/api/health/route.ts](../app/api/health/route.ts)
and [migration 0019](../supabase/migrations/0019_health_check.sql).

---

## 1. Generate and set the secret

```bash
openssl rand -hex 32
```

Set the result as `HEALTH_CHECK_SECRET` in:

1. **Cloudflare Pages → Settings → Environment Variables** (Production,
   encrypted). The schema requires at least 32 characters.
2. **GitHub repository → Settings → Secrets and variables → Actions** as a
   secret named `HEALTH_CHECK_SECRET` (used by the post-deploy smoke test).
3. **Your uptime monitor's custom-header configuration** (see below).

The same value must be present in all three places. Rotating the secret
means updating all three; no redeploy is needed because the route reads
`process.env.HEALTH_CHECK_SECRET` at call time.

---

## 2. Uptime monitor setup (Better Stack)

We use **Better Stack** (betterstack.com) — 30-second check intervals, status
page, and Slack/email alerting on the free tier.

### Monitors to create

| Monitor | URL | Purpose |
|---|---|---|
| Health probe | `https://makeitcompound.com/api/health` | Storage + worker liveness |
| Homepage | `https://makeitcompound.com` | Marketing site up |
| Login page | `https://makeitcompound.com/login` | Auth path up |
| Pricing page | `https://makeitcompound.com/pricing` | Revenue path up |
| Dev health probe | `https://dev.makeitcompound.com/api/health` | Dev env liveness |

### Primary health monitor — step-by-step

1. **Monitors → New monitor**
2. **Monitor type**: `HTTPS`
3. **URL**: `https://makeitcompound.com/api/health`
4. **Check frequency**: `30 seconds`
5. **Request method**: `GET`
6. **Request headers** → add:
   - Name: `x-health-token`
   - Value: *(paste the `HEALTH_CHECK_SECRET` value)*
7. **Expected status code**: `200`
8. **Expected response keyword** (optional but recommended): `"ok"`
9. **Alert after**: `2 consecutive failures` (avoids single-request flaps)
10. **Alert policy** → assign to your on-call email (`ADMIN_EMAIL`)
11. **Monitor name**: `Make It Compound — Health (prod)`
12. Save

Repeat for dev (`https://dev.makeitcompound.com/api/health`) using the same
secret — name it `Make It Compound — Health (dev)`. Alert policy can be
lower priority for dev.

### Functional page monitors — step-by-step

For homepage, login, and pricing:

1. **Monitor type**: `HTTPS`
2. **URL**: the page URL
3. **Check frequency**: `5 minutes` (these are keyword checks, no auth needed)
4. **Expected status code**: `200`
5. **Expected response keyword**: pick a string that proves the right page
   rendered (e.g. `"Make It Compound"` for homepage, `"Sign in"` for login)
6. **Alert policy**: same as the health monitor
7. Save

### Status page

1. **Status Pages → New status page**
2. **Subdomain**: `status.makeitcompound.com` (add CNAME `status.makeitcompound.com → statuspage.betterstack.com` in Cloudflare DNS)
3. **Add monitors** → select all five monitors above
4. **Public**: yes
5. Save — link from `/contact` and footer once live

### What the alerts look like

- `404` → secret is wrong or was rotated without updating the monitor
- `429` → monitor check frequency is too aggressive (> 10 req/min hits rate limit — 30s interval = 2/min, well within the cap)
- `503` → KV or D1 probe failed; check Cloudflare dashboard + D1 status
- timeout → worker is down or Cloudflare is having an incident
- keyword mismatch → page rendered but returned wrong content (deploy issue or routing problem)

---

## 3. GitHub Actions post-deploy smoke test

**Already wired** in `.github/workflows/ci.yml` — both `deploy-dev` and
`deploy-prod` jobs run a smoke test after the consumer worker deploys.

The steps wait 20 seconds for CF to promote the deployment, then call
`/api/health` with the `x-health-token` header and fail the job on any
non-200 response. The secret comes from `secrets.HEALTH_CHECK_SECRET`
(GitHub masks it in logs automatically).

To verify it's working, check the Actions run for any push to `main` —
the last two steps of each deploy job should be `Wait for deployment to
settle` and `Smoke-test /api/health (prod|dev)`.

### Troubleshooting a `403` from the smoke test (Cloudflare edge block)

The `/api/health` route itself **never returns 403** — it can only emit
`200` / `404` / `429` / `503`, and `middleware.ts` does not run on `/api/*`
paths. So a `403` reaching the smoke test comes from the **Cloudflare edge**
in front of the worker, before the request ever hits the route:

- **Bot Fight Mode / Super Bot Fight Mode** (Security → Bots) will `403` a
  bare `curl` from a GitHub Actions datacenter IP (the default `curl/x.y`
  User-Agent + a flagged ASN look exactly like a bot). The smoke step now
  sends a descriptive `User-Agent` and retries to dodge transient
  challenges, but if Bot Fight Mode is aggressive you must allow the probe.
- **WAF custom/managed rules** (Security → WAF) can block `/api/*` paths.

**Fix:** add a Cloudflare **WAF "Skip" / "Allow" rule** scoped to the health
probe so monitors and CI are never challenged. Either match the path —
`(http.request.uri.path eq "/api/health")` — or, tighter, match requests
carrying the secret header: `(http.request.uri.path eq "/api/health" and
any(http.request.headers["x-health-token"][*] ne ""))`. Place it above Bot
Fight Mode / managed rules. Better Stack monitors should be unaffected
because Cloudflare treats them as verified, but the same rule protects them
if that ever changes.

On a failing run the smoke step now prints the full response headers + body
(token redacted) so the `cf-ray` and any `x-deny-reason` are captured in the
CI log — paste the `cf-ray` into the Cloudflare **Security → Events** filter
to find the exact rule that fired.

---

## 4. Verifying the setup

After deploying, run these from your laptop:

```bash
# Missing token → 404 with empty body
curl -i https://makeitcompound.com/api/health
# Expect: HTTP/2 404, body is empty

# Wrong token → 404 with empty body
curl -i -H "x-health-token: nope" https://makeitcompound.com/api/health
# Expect: HTTP/2 404, body is empty

# Correct token → 200 + minimal JSON
curl -i -H "x-health-token: $HEALTH_CHECK_SECRET" \
  https://makeitcompound.com/api/health
# Expect: HTTP/2 200
# Body: {"status":"ok","timestamp":"…"}
```

Simulating a Supabase failure is best done in a staging environment —
revoke or rotate the service-role key temporarily, then call the endpoint.
Expect `503 {"status":"degraded","timestamp":"…"}` with **no** mention of
Supabase, environment variables, or the error message in the body.

---

## 5. Operational notes

- **Rate limit**: 10 requests per IP per minute, enforced at the application
  layer. Cloudflare's own rate limiter can be configured for the same path
  as defense in depth (CF Dashboard → Security → Rate Limiting Rules).
- **Probe table**: `public.health_check` is a single row, one column. RLS
  is enabled with no policies, so anon/authenticated clients are denied.
  Only the service-role key can read it.
- **What changes when you rotate the secret**: update the env var in
  Cloudflare Pages, the GitHub Actions secret, and the uptime monitor —
  no redeploy needed because the route reads `process.env` at call time.
