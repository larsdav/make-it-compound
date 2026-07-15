# Receipt / photo attachments on transactions — implementation plan

Status: **BUILT (v1) 2026-07-15** — same day as planned, with these
deviations from the text below (the build is authoritative; behavioral
contract now lives in
[specs/transactions-and-categorization.md](../specs/transactions-and-categorization.md)
§Receipt attachments):

- **EXIF handled at v1, better than planned:** images are re-encoded to webp
  through the IMAGES binding at upload, which strips EXIF/GPS and active
  content — the "fast-follow" below shipped day one, server-side.
- **Upload is multipart `file`** (matching `/api/coach/brand-logo`), not
  raw-body + `X-Filename`.
- **Mobile is library-picker only** (mirrors the avatar flow, works in the
  current native build); camera capture deferred — the permission strings
  would force a fresh native build.
- Registered in the user-data registry (`receipts/<userId>/` step-deleted;
  export-portability gap flagged), the deletion sweep, retention doc, and the
  audit-action union (`attachment.add`/`attachment.delete`).

**Receipt intelligence shipped same day (0138):** one vision pass per
uploaded image (Llama-4-Scout → Llama-3.2-Vision ladder, budget +
dual-party opt-out) stores an extraction that powers read-time split
suggestions, category suggestions (incl. everything-store disambiguation),
and total-verify — behavioral contract in
[specs/transactions-and-categorization.md](../specs/transactions-and-categorization.md)
§Receipt intelligence + [specs/ai-features.md](../specs/ai-features.md).
Camera capture code + permissions ship dark pending the next NATIVE mobile
build (version-gated in-app).

**Round 3 shipped same day (0139):** Receipt Inbox (capture-first,
server-suggested matches, user-confirmed), list-row quick-attach + paperclip
badges, receipt metadata + extractions folded into the GDPR export
(registry updated), and the Plus tax-receipts ZIP
(`GET /api/tax-summary/receipts?year=` via the store-only
[lib/zip.ts](../lib/zip.ts)). Contracts:
[specs/transactions-and-categorization.md](../specs/transactions-and-categorization.md)
§Receipt inbox + §Tax receipts bundle.

Original plan follows.

## Why

- The detail page is now the "full story of one charge" surface; a receipt is
  the missing artifact (Monarch + Copilot both ship this).
- Pairs with the Plus tax-summary export — a deductible expense with its
  receipt attached is the end-state workflow.

## Data model (DB_CORE, next migration — 0137 at time of writing)

```sql
-- Apply to: compound-core
CREATE TABLE IF NOT EXISTS transaction_attachments (
  id             TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL,             -- lives in compound-ledger; app-code validated (same pattern as transaction_splits)
  user_id        TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  r2_key         TEXT NOT NULL,             -- receipts/<userId>/<transactionId>/<attachmentId>.<ext>
  filename       TEXT NOT NULL,             -- sanitized original name (display only)
  content_type   TEXT NOT NULL,             -- image/jpeg | image/png | image/webp | application/pdf
  size_bytes     INTEGER NOT NULL,
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_txn_attachments_txn  ON transaction_attachments(transaction_id);
CREATE INDEX IF NOT EXISTS idx_txn_attachments_user ON transaction_attachments(user_id);
```

## Storage (non-negotiable contracts)

- **PRIVATE bucket only** — `R2_PRIVATE` via `requirePrivateR2(env)`
  ([lib/r2-private.ts](../lib/r2-private.ts)). Receipts are sensitive
  financial documents; the public `R2` binding (`assets.makeitcompound.com`
  serves it bucket-wide) is avatars/logos ONLY per the R2-segregation
  contract in CLAUDE.md. There is never a public URL to an attachment.
- Key scheme `receipts/<userId>/<transactionId>/<attachmentId>.<ext>` so the
  account-deletion purge is a single prefix list-and-delete.
- Caps: **5 MB/file**, **3 attachments/transaction**, JPEG/PNG/WebP/PDF only.
  Validate by MAGIC BYTES server-side, never the client content-type.
- EXIF: v1 accepts images as-is; note that receipt photos can carry GPS EXIF.
  Fast-follow: strip EXIF client-side on mobile (expo-image-manipulator
  re-encode) — cheaper than a Workers-side image pipeline.

## API surface (mirrors-first, like everything on the detail page)

| Route | Behavior |
|---|---|
| `POST /api/transactions/[id]/attachments` | Raw-body upload (`Content-Type` + `X-Filename` headers, like `POST /api/coach/brand-logo` — read that route for the pattern). Household-scoped txn check (upload is budget metadata, household-editable like notes); magic-byte sniff; caps; R2 put then D1 insert; returns the attachment object. Audit `attachment.add`. |
| `GET /api/attachments/[attachmentId]` | Streams bytes from R2_PRIVATE after a household-scope check on the owning row. `Content-Disposition: inline`. This is the ONLY read path. |
| `DELETE /api/attachments/[attachmentId]` | Uploader or txn owner; R2 delete then row delete. Audit `attachment.delete`. |
| Detail response | `transactionDetailResponseSchema` gains additive-optional `attachments: [{id, filename, contentType, sizeBytes, createdAt}]` — same wire-compat rules as the rest of the detail payload. |

Web uses the same REST routes from the client component (uploads don't fit
Server Actions well; precedent: brand-logo). No separate Server Action needed
— note this deviation in specs/mobile-and-api.md when building.

## Lifecycle & compliance (change-coupled docs, same change)

- **Account deletion**: the deletion workflow must purge the
  `receipts/<userId>/` prefix + `transaction_attachments` rows. Update
  [specs/data-lifecycle-and-retention.md](../specs/data-lifecycle-and-retention.md),
  [docs/data-retention.md](data-retention.md), and the ISO/SOC2 data
  inventory registers in the SAME change.
- **Manual-transaction delete** cascades: delete attachments (R2 + rows)
  before the row delete.
- No cold-storage archival — receipts live and die with the account.
- specs/transactions-and-categorization.md §Transaction detail gains an
  Attachments subsection; specs/security.md data-classification table gains
  the new artifact class.

## Clients

- **Web**: "Receipts" card on the detail page — file input (accept
  `image/*,application/pdf`), thumbnail grid (img src = the streaming GET),
  per-item delete with confirm. Skeleton: one more card block.
- **Mobile**: `expo-image-picker` is ALREADY a dependency (17.0.11) — camera +
  library. CHECK `app.json` for camera/photo permission strings before
  scheduling: if `NSCameraUsageDescription`/photo permissions aren't already
  declared, this needs a fresh native build, not just an EAS Update. Upload
  via `fetch` with the bearer token (the `api.ts` `request` helper is
  JSON-only; add a small `requestUpload`).
- Both render nothing when the server omits `attachments` (older server).

## Gating & cost

- All tiers in v1 — R2 storage at these caps is pennies; revisit only on
  abuse (the per-txn and size caps are the backstop).
- Tax tie-in (later, Plus): tax-summary export references attachment
  presence/links.

## Estimate

~1 session for migration + routes + web card + specs/compliance sweep;
+~half session mobile (more if the permission strings force a native build).

---

## Location maps — recommendation: DON'T build (2026-07-15)

Considered alongside this plan; parked deliberately:

- **Coverage is poor.** Plaid location fields (lat/lon/address) are absent on
  the majority of card transactions; what arrives is often just processor
  city/state. A map card that's empty 70%+ of the time reads as broken.
- **We don't store location today** → new columns + sync changes, and NO
  backfill without re-pulling transaction history (a real Plaid cost).
- **Rendering fights the security posture.** Map tiles mean a new external
  host in the strict CSP + a new vendor (Mapbox/Google keys, subprocessor +
  ISO/SOC2 register updates) or abusing OSM's tile policy. All that for a
  thumbnail map.
- **The job is already done cheaper.** "Do I recognize this charge?" is
  served by the raw statement descriptor + merchant history on the detail
  page. If more is ever wanted, the cheap middle path is storing Plaid's
  `location.city`/`region` (two text columns, new syncs only) and rendering
  "San Jose, CA" as one more Details row — no tiles, no vendor.
- Revisit only if "I don't recognize this transaction" becomes a measurable
  support theme.
