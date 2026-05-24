# `.well-known/` — Universal Links + App Links

These two files let iOS and Android route taps on `https://makeitcompound.com/...` straight into the installed mobile app instead of Safari/Chrome.

## Files

- **`apple-app-site-association`** — iOS Universal Links manifest. Must be served as `Content-Type: application/json` with **no file extension**. Apple fetches it from the apex domain on app install; misconfigure the MIME type and Universal Links silently fail.
- **`assetlinks.json`** — Android App Links manifest. Same idea, less fussy on content-type but `application/json` is correct.

## Placeholders to fill before launch

1. `apple-app-site-association` → replace `[PLACEHOLDER:TEAMID]` with your Apple Developer Team ID (10-char string, e.g. `ABC1234DEF`). Found in App Store Connect → Membership.
2. `assetlinks.json` → replace `[PLACEHOLDER: SHA-256 ...]` with the SHA-256 fingerprint of the Play upload key. Get from Play Console → app → "App integrity" → "App signing" → "Upload key certificate".

If the iOS bundle ID isn't `com.makeitcompound.app`, update both files to match.

## Required Next.js config change (not yet applied)

Next.js serves `public/` files but doesn't override Content-Type for extensionless files. Add this to `next.config.ts`'s `headers()` array when you're ready to wire mobile up:

```ts
{
  source: "/.well-known/apple-app-site-association",
  headers: [
    { key: "Content-Type",  value: "application/json" },
    { key: "Cache-Control", value: "public, max-age=3600" },
  ],
},
{
  source: "/.well-known/assetlinks.json",
  headers: [
    { key: "Content-Type",  value: "application/json" },
    { key: "Cache-Control", value: "public, max-age=3600" },
  ],
},
```

## Verifying after deploy

```bash
curl -I https://makeitcompound.com/.well-known/apple-app-site-association
# → Content-Type: application/json

curl -I https://makeitcompound.com/.well-known/assetlinks.json
# → Content-Type: application/json
```

Apple also offers a validator: <https://app-site-association.cdn-apple.com/a/v1/makeitcompound.com>

Google: <https://developers.google.com/digital-asset-links/tools/generator>
