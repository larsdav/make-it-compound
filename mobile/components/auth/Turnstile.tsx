import { useCallback, useMemo } from "react";
import { View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { useTheme } from "../../contexts/ThemeContext";

/**
 * Cloudflare Turnstile for React Native.
 *
 * The native app can't render the web `@marsidev/react-turnstile` widget, so we
 * host the official Turnstile script inside a WebView and bridge the token out
 * via `window.ReactNativeWebView.postMessage`. The token is then forwarded to
 * Supabase's native CAPTCHA via `options.captchaToken` on
 * `signInWithOtp`/`signInWithPassword` — Supabase redeems the single-use token
 * (we never verify it on-device). Mirrors the web forms, which gate the submit
 * button until a token is present.
 *
 * The WebView's origin (set via `baseUrl`) MUST be an allowed hostname on the
 * Turnstile widget's config in Cloudflare — we use EXPO_PUBLIC_API_URL
 * (dev/prod app domain), which is already allowlisted for the web widget.
 *
 * When EXPO_PUBLIC_TURNSTILE_SITE_KEY is unset (local dev), this renders
 * nothing and the screens seed a "dev" sentinel so sign-in isn't blocked —
 * exactly like the web behavior when NEXT_PUBLIC_TURNSTILE_SITE_KEY is empty.
 */

const SITE_KEY = process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY;
const BASE_URL = process.env.EXPO_PUBLIC_API_URL ?? "https://makeitcompound.com";

/** Sentinel the screens use when no site key is configured (dev). */
export const TURNSTILE_DEV_TOKEN = "dev";
/** True when a real Turnstile challenge is required (a site key is configured). */
export const turnstileEnabled = Boolean(SITE_KEY);

type Props = {
  /** Fresh, single-use token from a solved challenge. */
  onToken: (token: string) => void;
  /** Token expired or was reset — clear it so the button re-disables. */
  onExpire?: () => void;
  /** Challenge failed to load / errored. */
  onError?: () => void;
};

function buildHtml(siteKey: string, theme: "light" | "dark"): string {
  // explicit render + onload callback so we control sizing and theme.
  return `<!DOCTYPE html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
    <style>
      html, body { margin: 0; padding: 0; background: transparent; overflow: hidden; }
      #cf { display: flex; justify-content: center; }
    </style>
    <!-- No SRI hash: Cloudflare's Turnstile api.js is an intentionally
         versionless loader that Cloudflare updates in place and does NOT
         publish a stable hash for; pinning integrity="" would break the widget
         on every CF update. Same as the web @marsidev/react-turnstile loader. -->
    <script src="https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onTurnstileLoad&render=explicit" async defer></script>
  </head>
  <body>
    <div id="cf"></div>
    <script>
      function post(msg) {
        if (window.ReactNativeWebView) {
          window.ReactNativeWebView.postMessage(JSON.stringify(msg));
        }
      }
      window.onTurnstileLoad = function () {
        try {
          turnstile.render('#cf', {
            sitekey: ${JSON.stringify(siteKey)},
            theme: ${JSON.stringify(theme)},
            callback: function (token) { post({ type: 'token', token: token }); },
            'expired-callback': function () { post({ type: 'expired' }); },
            'error-callback': function () { post({ type: 'error' }); return true; },
          });
        } catch (e) {
          post({ type: 'error' });
        }
      };
    </script>
  </body>
</html>`;
}

export function Turnstile({ onToken, onExpire, onError }: Props) {
  const { resolved } = useTheme();

  const html = useMemo(
    () => (SITE_KEY ? buildHtml(SITE_KEY, resolved === "dark" ? "dark" : "light") : ""),
    [resolved],
  );

  const handleMessage = useCallback(
    (e: WebViewMessageEvent) => {
      try {
        const data = JSON.parse(e.nativeEvent.data) as { type: string; token?: string };
        if (data.type === "token" && data.token) onToken(data.token);
        else if (data.type === "expired") onExpire?.();
        else if (data.type === "error") onError?.();
      } catch {
        onError?.();
      }
    },
    [onToken, onExpire, onError],
  );

  // No site key → nothing to render (dev). Screens handle the dev sentinel.
  if (!SITE_KEY) return null;

  return (
    <View style={{ height: 70, width: "100%" }}>
      <WebView
        originWhitelist={["*"]}
        source={{ html, baseUrl: BASE_URL }}
        onMessage={handleMessage}
        onError={() => onError?.()}
        onHttpError={() => onError?.()}
        scrollEnabled={false}
        javaScriptEnabled
        // Transparent so the widget sits flush on the form background.
        style={{ backgroundColor: "transparent" }}
        // The challenge can pop an interactive overlay; keep it usable.
        setSupportMultipleWindows={false}
      />
    </View>
  );
}
