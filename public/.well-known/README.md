# `.well-known/` — Universal Links + App Links + agent discovery

iOS/Android deep-link manifests plus the RFC 9727 API catalog.

## Serving model (important — changed 2026-07-23)

OpenNext serves `public/` files straight from the Cloudflare asset layer,
where `next.config.ts` `headers()` rules **never apply**. An extensionless
static file therefore ships with **no Content-Type** — which is exactly what
was happening to `apple-app-site-association` in production (Apple hard-
requires `application/json` and iOS silently drops the association
otherwise). So:

- **`apple-app-site-association`** (iOS Universal Links) and
  **`api-catalog`** (RFC 9727 linkset) are **route handlers** in
  `app/well-known/*/route.ts`, reached via rewrites in `next.config.ts`
  (`/.well-known/<name>` → `/well-known/<name>`). The route sets the MIME
  itself. Do NOT re-add these as static files here — the asset layer would
  serve them first, headerless.
- **`assetlinks.json`** (Android App Links) stays a static file in this
  directory — its `.json` extension already yields `application/json` from
  the asset layer's extension mapping.
- **`security.txt`** stays static (`.txt` → `text/plain`).

Guarded by `__tests__/app/agent-discovery.test.ts`.

## Placeholders to fill before mobile launch

1. `app/well-known/apple-app-site-association/route.ts` → replace
   `[PLACEHOLDER:TEAMID]` with the Apple Developer Team ID (10-char string,
   e.g. `ABC1234DEF`). Found in App Store Connect → Membership.
2. `assetlinks.json` → replace `[PLACEHOLDER: SHA-256 ...]` with the SHA-256
   fingerprint of the Play upload key. Get from Play Console → app → "App
   integrity" → "App signing" → "Upload key certificate".

If the iOS bundle ID isn't `com.makeitcompound.app`, update both to match.

## Verifying after deploy

```bash
curl -sI https://makeitcompound.com/.well-known/apple-app-site-association -A "Mozilla/5.0"
# → Content-Type: application/json

curl -sI https://makeitcompound.com/.well-known/assetlinks.json -A "Mozilla/5.0"
# → Content-Type: application/json

curl -sI https://makeitcompound.com/.well-known/api-catalog -A "Mozilla/5.0"
# → Content-Type: application/linkset+json
```

(The `-A` browser-ish User-Agent matters: Super Bot Fight Mode serves bare
curl a 403 challenge page.)

Apple validator: <https://app-site-association.cdn-apple.com/a/v1/makeitcompound.com>

Google: <https://developers.google.com/digital-asset-links/tools/generator>
