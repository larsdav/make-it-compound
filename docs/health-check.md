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

## 2. Uptime monitor setup

Either UptimeRobot or Better Uptime works — both support custom request
headers on HTTP(s) monitors.

### Configuration

| Field | Value |
|---|---|
| Monitor type        | HTTP(s) |
| URL                 | `https://makeitcompound.com/api/health` |
| HTTP method         | `GET` |
| Custom header name  | `x-health-token` |
| Custom header value | *(paste the HEALTH_CHECK_SECRET value)* |
| Ping interval       | **5 minutes** |
| Expected status     | `200` |
| Alert condition     | **Any response other than 200** (covers 404, 429, 503, timeout) |
| Timeout             | 10 seconds |

### UptimeRobot — step-by-step

1. **Dashboard → Add New Monitor**
2. Monitor Type: **HTTP(s)**
3. Friendly Name: `Make It Compound — Health`
4. URL: `https://makeitcompound.com/api/health`
5. Monitoring Interval: **5 minutes**
6. **Advanced Settings → Custom HTTP Headers** → enter:
   ```
   x-health-token:THE-SECRET-VALUE
   ```
7. **Alert Contacts** → select the on-call destination(s)
8. Save

### Better Uptime — step-by-step

1. **Monitors → Create monitor**
2. URL: `https://makeitcompound.com/api/health`
3. Check frequency: **5 minutes**
4. **Request headers** → add `x-health-token: THE-SECRET-VALUE`
5. **Expected status code**: `200`
6. **On-call schedule** → assign to the right escalation policy
7. Save

### What the alerts look like

- `404` → secret is wrong (or got rotated and not updated in the monitor)
- `429` → monitor is over the 10 req/min cap (your interval is too aggressive)
- `503` → Supabase probe failed; check Supabase status and CF logs
- timeout → app or CF Pages is down

---

## 3. GitHub Actions post-deploy smoke test

Add this step to the workflow that runs after the Cloudflare Pages
deployment completes. The step waits 15 seconds for CF to fully promote
the deployment, then hits the gated endpoint and fails the pipeline on
any non-200 response.

```yaml
# .github/workflows/deploy.yml (or wherever your deploy job lives)
- name: Wait for deployment to settle
  run: sleep 15

- name: Smoke-test /api/health
  env:
    HEALTH_CHECK_SECRET: ${{ secrets.HEALTH_CHECK_SECRET }}
    HEALTH_URL:          https://makeitcompound.com/api/health
  run: |
    # Pipe the secret via stdin so it never appears in process args / logs.
    # `set +x` ensures no command echoing prints the value either.
    set +x
    status=$(printf '%s' "$HEALTH_CHECK_SECRET" | \
      curl --silent --show-error \
           --output /dev/null \
           --write-out '%{http_code}' \
           --max-time 10 \
           --header @- <<< "x-health-token: $HEALTH_CHECK_SECRET" \
           "$HEALTH_URL")

    if [ "$status" != "200" ]; then
      echo "::error::Health check returned HTTP $status (expected 200)"
      exit 1
    fi
    echo "Health check passed: $status"
```

### Notes

- The secret is sourced from `secrets.HEALTH_CHECK_SECRET` — GitHub masks
  any literal occurrence of secret values in logs automatically, so even
  if the curl command were echoed, the value would print as `***`.
- We use `set +x` and route through stdin as belt-and-braces — the header
  value is never on the command line.
- `--write-out '%{http_code}'` returns only the numeric status code, so we
  compare without parsing any body.
- A `200` is the only success condition. `429` from the rate limiter
  (10/min/IP) is treated as a failure — if you deploy more than 10 times
  per minute, you have other problems.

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
