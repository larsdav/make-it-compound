# Tagline Update Report

> **ARCHIVED — one-off task report (2026-06-11).** The tagline change is long since shipped (baked into `lib/copy.ts` + `mobile/constants/copy.ts`). One item is obsolete: it mentions ConvertKit broadcast templates, but ConvertKit was removed 2026-06-23 (consolidated onto Resend). Kept for provenance only.

Date: 2026-06-11
Old tagline: "Money Made Simple"
New tagline: "Every dollar, building on the last."

## Inventory result

A full case-insensitive repo search (all text file types, including multiline
matches split across JSX lines, plus the partial phrase "made simple" and the
earlier-iteration phrases "make everyday dollars" / "spend less. save more")
found **exactly one instance** of the old tagline in the entire repository:

| File | Line | Old | New |
|---|---|---|---|
| `mobile/app/(auth)/index.tsx` | 22 | `Money made simple.` | `{copy.tagline}` → `Every dollar, building on the last.` |

Everything else on the prompt's checklist was searched and contains **no**
tagline to replace: web `metadata` exports, `app/layout.tsx`, marketing pages,
login/signup, email templates, `package.json`, `README.md`, `CLAUDE.md`,
`public/` manifests and SVGs (incl. og assets), Sanity schemas, `app.json`,
`mobile/docs/app-store-metadata.md`, and push-notification copy. No
replacements were needed there, and per the session scope the tagline was not
added to locations where it didn't previously exist.

## Files Updated

- `mobile/app/(auth)/index.tsx:22` — splash/welcome headline now renders
  `copy.tagline` (was the hardcoded string `Money made simple.`). The
  supporting line "With a coach in your corner." is unchanged.

## Files Created

- `mobile/constants/copy.ts` — centralized copy constants
  (`tagline`, `taglineShort`, `appName`, `brandName`).
- `lib/copy.ts` — web mirror of the same constants (plus `url`). No web
  surface currently renders the tagline, so nothing imports it yet; it exists
  so any future web placement is a one-line import.

## Locations Requiring Manual Update (Outside Repo)

None were found referenced in the repo, but these external surfaces cannot be
verified from code and should be checked by hand:

- App Store / Play Store listing subtitle + description (drafts in
  `mobile/docs/app-store-metadata.md` do **not** contain the old tagline).
- ConvertKit broadcast templates managed in the ConvertKit dashboard.
- Social bios (X/LinkedIn/YouTube channel description), Calendly page copy.
- Better Stack status page description.

## Centralization

`copy.ts` constants did not previously exist on either platform; both were
created this session (see Files Created).

## Verification

- [x] grep confirms zero remaining instances of "money made simple" (any
  case, any punctuation variant, multiline) outside node_modules/.git
- [x] `tsc --noEmit` passes on mobile
- [x] `tsc --noEmit` on web: the only errors are 5 pre-existing ones in the
  uncommitted skeleton-loading work (`app/(app)/app/reports/ReportsList.tsx`,
  `components/app/LedgerHistory.tsx` — missing `Skeleton` import), present
  before this change and untouched by it. `lib/copy.ts` introduces no errors.
- [ ] Splash render on a 375 px viewport not visually verified this session.
  Note: the new tagline is longer than the old one; at `text-4xl font-bold`
  with `px-8` it will wrap to two centered lines, breaking naturally after
  the comma ("Every dollar," / "building on the last."). That is an expected
  multi-line wrap, not the trailing-period orphan the brief warns about —
  confirm on device/emulator before store screenshots.

## Addendum — 2026-06-11 brand-alignment pass

The brand-alignment session added the tagline to web surfaces where the
original session deliberately left it absent ("no web surface currently
renders the tagline" no longer holds):

- `components/layout/Footer.tsx` — brand statement under the logo (renders
  `copy.tagline` on every marketing page; first web import of `lib/copy.ts`).
- `app/layout.tsx` root `metadata.description` — now opens with the tagline.
- `public/manifest.json` description — now opens with the tagline.
- `package.json` — `description` field added.
- `lib/email.ts` — all six transactional-email footers carry the tagline as
  an italic brand statement above the © line.
