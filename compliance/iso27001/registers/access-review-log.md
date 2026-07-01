# Access Review Log

**ISO 27001:2022 A.5.18 / A.8.2** | Owner: David Larsen | Started: 2026-07-01

Periodic review of who holds privileged access and whether it is still needed —
app admin, and the Cloudflare / Supabase / GitHub platform consoles. Target
cadence: quarterly (at least annually). Policy: [08](../08-access-control-policy.md).

| Review date | Principals reviewed | Access confirmed still needed? | Changes made | Reviewer |
|---|---|---|---|---|
| _pending — first review due by 2026-09-30 (CA-06)_ | App admin (`ADMIN_EMAIL`); CF API token; Supabase project; GitHub Actions secrets | — | — | Founder |

**Scope checklist for each review:**
- App users with `role='admin'` — matches `ADMIN_EMAIL`, single principal.
- Cloudflare account members + API tokens — least privilege, rotate stale.
- Supabase project members + service-role key holders.
- GitHub repo collaborators + Actions secrets.
- Any shared secret held by a departed contractor → rotate.

| Version | Date | Change |
|---|---|---|
| 1.0 | 2026-07-01 | Initial issue; first review pending. |
