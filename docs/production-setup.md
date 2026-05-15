# Production Setup: Cloudflare Pages + Supabase

Follow these steps **in order** when deploying to a new environment.

---

## 1. Supabase Dashboard Settings

### Site URL
- Go to **Supabase Dashboard → Authentication → URL Configuration**
- Set **Site URL** to your production domain:
  ```
  https://makeitcompound.com
  ```
  (or your Cloudflare Pages preview URL like `https://make-it-compound.pages.dev`)

### Redirect URLs (Auth)
Add **all** domains that users will sign in from:
```
https://makeitcompound.com/auth/callback
https://make-it-compound.pages.dev/auth/callback
https://*.make-it-compound.pages.dev/auth/callback
```

> **Why:** Supabase rejects magic-link redirects to URLs not in this allowlist.
> Preview deployments have random subdomains, so the wildcard entry covers them.

### Email Templates (optional)
- Go to **Authentication → Email Templates**
- Update the magic link email to use your branding
- Make sure the confirm URL uses `{{ .ConfirmationURL }}` — don't hardcode a domain

---

## 2. Cloudflare Pages Environment Variables

Go to **CF Pages → Settings → Environment Variables** and add:

### Required (Production + Preview)
| Variable | Value | Notes |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | `https://vhtgxnhchlbucrkonogx.supabase.co` | From Supabase → Project Settings → API |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | `eyJ...` | Public anon key — safe to expose |
| `SUPABASE_SERVICE_ROLE_KEY` | `eyJ...` | **Keep secret** — server-only |
| `NEXT_PUBLIC_SITE_URL` | `https://makeitcompound.com` | Production domain |

### Required for Email Subscriptions
| Variable | Value |
|---|---|
| `CONVERTKIT_API_KEY` | From ConvertKit → Settings → Advanced |
| `NEXT_PUBLIC_CONVERTKIT_FORM_ID` | `9439571` |

### Required for Sanity CMS
| Variable | Value |
|---|---|
| `NEXT_PUBLIC_SANITY_PROJECT_ID` | `gyw86hod` |
| `NEXT_PUBLIC_SANITY_DATASET` | `production` |
| `NEXT_PUBLIC_SANITY_API_VERSION` | `2026-05-12` |
| `SANITY_API_TOKEN` | From Sanity → Manage → API → Tokens |

### Optional (Plaid, once ready for production)
| Variable | Value |
|---|---|
| `PLAID_CLIENT_ID` | From Plaid dashboard |
| `PLAID_SECRET` | Production secret |
| `PLAID_ENV` | `production` |
| `PLAID_WEBHOOK_URL` | `https://makeitcompound.com/api/plaid/webhook` |
| `APP_ENCRYPTION_KEY` | Random 32+ char string |
| `RESEND_API_KEY` | For summary emails |

---

## 3. Verify Deployment

After deploying, visit:
```
https://makeitcompound.com/api/health
```

You should see `"ok": true` with all required checks passing:
```json
{
  "ok": true,
  "checks": {
    "supabase_url": true,
    "supabase_anon_key": true,
    "supabase_service_role": true,
    "supabase_reachable": true,
    ...
  }
}
```

---

## 4. Test the Full Auth Flow

1. Go to `/auth/sign-in`
2. Enter an email address that has a profile in Supabase
3. Check the inbox — you should receive a magic link within 30 seconds
4. Click the link — it should redirect to `/auth/callback?code=...`
5. You should land on `/app` dashboard

### Common failures and fixes

| Symptom | Cause | Fix |
|---|---|---|
| "Email not confirmed" error | Supabase email confirmations enabled | Disable in Auth Settings → "Confirm email" |
| Redirect to `/auth/sign-in?error=...` | The callback URL not in Supabase allowlist | Add production URL to Supabase → Auth → Redirect URLs |
| `/app` accessible without signing in | Supabase env vars missing in CF Pages | Add env vars in CF Pages dashboard |
| White screen / 500 error on `/app` | `SUPABASE_SERVICE_ROLE_KEY` not set | Add to CF Pages env vars |
| Magic link never arrives | Email provider rate limit or spam | Check Supabase Auth logs |

---

## 5. Running Supabase Migrations in Production

The Supabase production database needs the migrations applied once:

```bash
# Point to production
export SUPABASE_DB_URL="postgresql://postgres.vhtgxnhchlbucrkonogx:[password]@aws-0-us-east-1.pooler.supabase.com:5432/postgres"

# Run migrations in order
psql $SUPABASE_DB_URL -f supabase/migrations/0002_budgeting.sql
psql $SUPABASE_DB_URL -f supabase/migrations/0003_net_worth_snapshots.sql
psql $SUPABASE_DB_URL -f supabase/migrations/0004_indexes.sql
psql $SUPABASE_DB_URL -f supabase/migrations/0005_manual_transactions_coaching_notes.sql
psql $SUPABASE_DB_URL -f supabase/migrations/0006_features.sql
```

Or use the Supabase CLI:
```bash
supabase db push --db-url $SUPABASE_DB_URL
```

---

## 6. Create Your Admin Account

After signing in for the first time, grant yourself admin access:

1. Go to **Supabase Dashboard → Table Editor → profiles**
2. Find your row by email
3. Set `role` to `admin`

Or use the SQL editor:
```sql
UPDATE profiles SET role = 'admin' WHERE id = auth.uid();
```
