# Signup gate — runtime open/close switch

**Status:** Self-serve account creation (consumer signup + coach application) is
**OPEN in production** — `SIGNUPS_ENABLED=true` was set on the prod worker at
launch (2026-07-07). This is a runtime flag, not a code state — re-closing it in
an emergency is a one-line config change, no deploy required (set it to `false`).

## TL;DR — to open signups

Set one environment variable on the **production** worker and you're done:

```powershell
npx wrangler secret put SIGNUPS_ENABLED       # enter: true
# (or set it as a plain var in wrangler config if you prefer it non-secret)
```

Value `true` / `1` / `yes` opens signups. That's the entire revert. No code change,
no rebuild, no migration. To re-close, set it to `false` (or remove it — see below).

## How the gate resolves (so you know exactly what the flag does)

Logic lives in [lib/signups.ts](../lib/signups.ts) (`signupsEnabled()`):

1. `SIGNUPS_ENABLED` explicitly set → honored (`true`/`1`/`yes` = open, anything
   else = closed).
2. **Unset** → open everywhere **except** production. Keyed off `ENVIRONMENT`
   (not `NODE_ENV`), same rule as `schemas/env.ts`, because both workers build
   with `NODE_ENV=production` and only `ENVIRONMENT` distinguishes the prod
   worker from the deployed dev worker.

Today `SIGNUPS_ENABLED=true` is set on prod, so: **prod = open,
dev/CI/jest/demo-seed = open** (unset there, non-prod default). Deleting the var
from prod would revert it to closed-by-default — so keep the explicit `true` set
now that we're launched.

## What the flag controls (everything flips together — no orphan surfaces)

The same `signupsEnabled()` call gates **all** of these, so opening the flag opens
the whole funnel atomically:

**Server (fail-closed — the real enforcement):**
- `requestSignupMagicLink` — consumer magic-link signup ([app/(auth)/auth/sign-in/actions.ts](<../app/(auth)/auth/sign-in/actions.ts>))
- `signupWithPassword` — consumer password signup (same file)
- `submitCoachApplyForm` — coach application action ([app/(main)/coaches/apply/actions.ts](<../app/(main)/coaches/apply/actions.ts>))
- `submitCoachApplication` — lib backstop guard ([lib/coach/applications.ts](../lib/coach/applications.ts)), in case a future caller bypasses the action

**UI (cosmetic "coming soon" states):**
- `/signup` page renders a coming-soon card instead of the form ([app/(auth)/signup/page.tsx](<../app/(auth)/signup/page.tsx>))
- `/coaches/apply` page renders a coming-soon state instead of the form ([app/(main)/coaches/apply/page.tsx](<../app/(main)/coaches/apply/page.tsx>))
- Homepage hero shows a "Launching soon" badge ([app/(main)/page.tsx](<../app/(main)/page.tsx>))

Marketing CTAs ("Get started", "Apply as a Coach", etc.) were intentionally left
pointing at `/signup` and `/coaches/apply` — they keep working and simply land on
the coming-soon state while closed, then on the real forms once open. Nothing to
revert there.

## Launch checklist (open signups)

1. **Confirm billing is live first** — `SIGNUPS_ENABLED=true` lets people create
   accounts and reach checkout. Have Paddle approved + the `PADDLE_*` vars set on
   prod (the env guard in `schemas/env.ts` will block the deploy if the core four
   are missing) and `BILLING_CHECKOUT_ENABLED` (if/when added) flipped on.
2. `npx wrangler secret put SIGNUPS_ENABLED` → `true` on the **prod** worker.
3. Verify: load prod `/signup` and `/coaches/apply` — forms should render (not the
   coming-soon cards); the homepage "Launching soon" badge should be gone.
4. Smoke-test one real consumer signup + one coach application end-to-end.

## Full code removal (optional, much later)

If you eventually want the gate gone entirely (not just opened), it's a clean
delete because it's centralized:

1. Delete [lib/signups.ts](../lib/signups.ts) and [__tests__/lib/signups.test.ts](../__tests__/lib/signups.test.ts).
2. Remove the `signupsEnabled()` import + guard line from the four server files
   listed above (each is a single 2-line block with a `// Pre-launch:` comment).
3. Remove the `if (!signupsEnabled()) { return <coming-soon/> }` block from the
   two pages and the `launchingSoon` badge from the homepage hero.
4. Drop the `SIGNUPS_ENABLED` row from CLAUDE.md's env list and this doc.

Until then, leaving the gate code in place with `SIGNUPS_ENABLED=true` is harmless
— it's a no-op when open.
